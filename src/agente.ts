import Anthropic from "@anthropic-ai/sdk";
import type { Contexto } from "./herramientas.js";
import { definiciones, ejecutar } from "./herramientas.js";
import { promptSistema } from "./prompt.js";
import { entorno } from "./config.js";
import type { Canal, Lead } from "./store.js";

type Beta = Anthropic.Beta.Messages.BetaMessage;
type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/** Llama al modelo. Se puede sustituir en los tests por una función que devuelve respuestas preparadas. */
export type LlamadaModelo = (params: Params) => Promise<Beta>;

export function llamadaReal(): LlamadaModelo {
  const client = new Anthropic();
  return (params) => client.beta.messages.create(params);
}

export interface ResultadoTurno {
  texto: string | null;
  herramientas: string[];
  rechazado?: boolean;
}

const MAX_VUELTAS = 8;

export class Agente {
  private sistema: string;

  constructor(
    private ctx: Contexto,
    private llamar: LlamadaModelo,
  ) {
    this.sistema = promptSistema(ctx.agencia, ctx.inmuebles);
  }

  cabecera(canal: Canal): string {
    const zona = this.ctx.agencia.horarioVisitas.zonaHoraria;
    const ahora = new Intl.DateTimeFormat("es-ES", { timeZone: zona, dateStyle: "full", timeStyle: "short" }).format(this.ctx.ahora());
    return `[Canal: ${canal} · ${ahora} (${zona})]`;
  }

  /**
   * Añade un mensaje (del contacto o un evento interno) al historial y ejecuta el
   * bucle de herramientas hasta que el modelo termina. Devuelve el texto a enviar.
   */
  async turno(leadId: string, texto: string): Promise<ResultadoTurno> {
    const store = this.ctx.store;
    const lead = store.lead(leadId);
    if (!lead) throw new Error(`Lead ${leadId} no existe`);

    store.anadirHistorial(leadId, { role: "user", content: [{ type: "text", text: texto }] });
    const usadas: string[] = [];

    for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
      const actual = store.lead(leadId) as Lead;
      const resp = await this.llamar({
        model: entorno.modelo,
        max_tokens: 16000,
        system: [{ type: "text", text: this.sistema, cache_control: { type: "ephemeral" } }],
        tools: definiciones,
        messages: actual.historial,
        cache_control: { type: "ephemeral" },
        output_config: { effort: entorno.esfuerzo },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });

      store.anadirHistorial(leadId, { role: "assistant", content: resp.content as Anthropic.Beta.Messages.BetaContentBlockParam[] });

      if (resp.stop_reason === "refusal") {
        return { texto: null, herramientas: usadas, rechazado: true };
      }

      const usos = resp.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
      if (resp.stop_reason !== "tool_use" || usos.length === 0) {
        const textoFinal = resp.content
          .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();
        return { texto: textoFinal || null, herramientas: usadas };
      }

      const resultados: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = usos.map((u) => {
        usadas.push(u.name);
        try {
          const salida = ejecutar(this.ctx, store.lead(leadId) as Lead, u.name, u.input);
          return { type: "tool_result", tool_use_id: u.id, content: salida };
        } catch (err) {
          return { type: "tool_result", tool_use_id: u.id, content: (err as Error).message, is_error: true };
        }
      });
      store.anadirHistorial(leadId, { role: "user", content: resultados });
    }
    return { texto: null, herramientas: usadas };
  }
}
