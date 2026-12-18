import Anthropic from "@anthropic-ai/sdk";
import type { Contexto } from "./herramientas.js";
import { definicionesPara, ejecutar } from "./herramientas.js";
import { promptSistema } from "./prompt.js";
import { entorno } from "./config.js";
import type { Canal, Lead } from "./tipos.js";
import type { ArchivoParaModelo } from "./motor.js";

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

/**
 * Deja solo lo que va dirigido al contacto. Quita la marca de «no contestar» y los
 * párrafos que son enteros una nota entre paréntesis (razonamientos internos del
 * modelo, como los «(Anotado…)» del historial), que nunca deben llegarle al cliente.
 * Devuelve null si no queda nada que enviar.
 */
export function soloParaElContacto(texto: string): string | null {
  const limpio = texto
    .replaceAll(/\[\s*sin respuesta\s*\]/gi, "")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !/^\([\s\S]*\)$/.test(p))
    .join("\n\n")
    .trim();
  return limpio || null;
}

/** Envuelve la llamada al modelo para apuntar los tokens que gasta cada agencia (sin frenar nunca la respuesta). */
export function conConsumo(llamar: LlamadaModelo, repo: { registrarConsumo(modelo: string, u: Beta["usage"] | undefined): Promise<void> }): LlamadaModelo {
  return async (params) => {
    const resp = await llamar(params);
    await repo.registrarConsumo(resp.model ?? String(params.model), resp.usage).catch((e) => console.error("[consumo]", (e as Error).message));
    return resp;
  };
}

/** Atiende los turnos de una agencia. Se crea con el contexto fresco de cada agencia. */
export class Agente {
  private sistema: string;

  private llamar: LlamadaModelo;

  constructor(
    private ctx: Contexto,
    llamar: LlamadaModelo,
  ) {
    this.llamar = conConsumo(llamar, ctx.repo);
    this.sistema = promptSistema(ctx.agencia, ctx.comerciales.filter((c) => c.activo), ctx.inmuebles);
  }

  cabecera(canal: Canal): string {
    const zona = this.ctx.agencia.config.horarioVisitas.zonaHoraria;
    const ahora = new Intl.DateTimeFormat("es-ES", { timeZone: zona, dateStyle: "full", timeStyle: "short" }).format(this.ctx.ahora());
    return `[Canal: ${canal} · ${ahora} (${zona})]`;
  }

  /**
   * Redacta (sin enviar ni tocar el historial) la próxima respuesta para que una persona del
   * equipo la revise. No usa herramientas: trabaja con la conversación visible y la ficha.
   */
  async sugerir(lead: Lead, quien: string, o: { privacidad?: string } = {}): Promise<string> {
    const nombres = { lead: lead.nombre ?? "Cliente", agente: "Asistente", comercial: "Agencia", sistema: "Nota interna" };
    const conversacion = lead.mensajes
      .slice(-30)
      .map((m) => `${nombres[m.de]} (${m.canal}): ${m.texto}`)
      .join("\n");
    const ficha = [
      lead.inmuebleRef ? `Piso de interés: ${lead.inmuebleRef}` : "",
      ...Object.entries(lead.cualificacion ?? {}).map(([k, v]) => `${k}: ${v}`),
    ].filter(Boolean).join("\n");
    const canal = ({ email: "email", telegram: "Telegram", messenger: "Messenger de Facebook", instagram: "Instagram", whatsapp: "WhatsApp" } as const)[lead.canal];
    const peticion = `${this.cabecera(lead.canal)}
[Petición interna del equipo, no del cliente: ${quien}, de la agencia, lleva esta conversación y quiere un borrador de su próxima respuesta al cliente por ${canal}. Escríbelo en primera persona como ${quien} (una persona de la agencia, no el asistente automático), breve y en el tono de la agencia. Usa solo datos de la cartera y de esta conversación; si falta un dato, déjalo entre [corchetes] para que lo complete. Devuelve solo el texto del mensaje, sin comillas ni explicaciones.${o.privacidad ? ` Es la primera respuesta a este contacto: añade al final una línea breve de privacidad (usaremos sus datos solo para gestionar su consulta; política en ${o.privacidad}).` : ""}]

Ficha del contacto:
${ficha || "(sin datos)"}

Conversación hasta ahora:
${conversacion || "(sin mensajes)"}`;
    const resp = await this.llamar({
      model: entorno.modelo,
      max_tokens: 4000,
      system: [{ type: "text", text: this.sistema, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: [{ type: "text", text: peticion }] }],
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    if (resp.stop_reason === "refusal") throw new Error("El asistente no ha querido redactar esta respuesta. Escríbela tú.");
    const texto = resp.content
      .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    if (!texto) throw new Error("El asistente no ha devuelto ningún borrador. Prueba otra vez.");
    return texto;
  }

  /**
   * Añade un mensaje (del contacto o un evento interno) al historial y ejecuta el
   * bucle de herramientas hasta que el modelo termina. Devuelve el texto a enviar.
   */
  async turno(leadId: string, texto: string, archivos: ArchivoParaModelo[] = []): Promise<ResultadoTurno> {
    const repo = this.ctx.repo;
    const historial = await repo.historial(leadId);
    // Las fotos y PDF van en este turno; en el historial guardado queda solo una nota,
    // para no reenviarlos (ni pagarlos) en cada mensaje siguiente.
    const bloques: Anthropic.Beta.Messages.BetaContentBlockParam[] = archivos.map((a) =>
      a.mime === "application/pdf"
        ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: a.base64 }, ...(a.nombre ? { title: a.nombre } : {}) }
        : { type: "image", source: { type: "base64", media_type: a.mime as "image/jpeg", data: a.base64 } },
    );
    const nuevo: Anthropic.Beta.Messages.BetaMessageParam = { role: "user", content: [...bloques, { type: "text", text: texto }] };
    historial.push(nuevo);
    const notaArchivos = archivos.length
      ? [{ type: "text" as const, text: `[El contacto envió ${archivos.length === 1 ? "un archivo" : `${archivos.length} archivos`} (${archivos.map((a) => (a.mime === "application/pdf" ? "PDF" : "foto")).join(", ")}) que viste en este turno; no se guardan en el historial.]` }]
      : [];
    await repo.anadirHistorial(leadId, { role: "user", content: [...notaArchivos, { type: "text", text: texto }] });
    const usadas: string[] = [];
    // Lo que el modelo escribe al contacto puede ir junto a una llamada a herramienta
    // (p. ej. responde y a la vez guarda datos): se junta el texto de todas las vueltas.
    const escrito: string[] = [];

    for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
      const resp = await this.llamar({
        model: entorno.modelo,
        max_tokens: 16000,
        system: [{ type: "text", text: this.sistema, cache_control: { type: "ephemeral" } }],
        tools: definicionesPara(this.ctx.agencia),
        messages: historial,
        cache_control: { type: "ephemeral" },
        output_config: { effort: entorno.esfuerzo },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });

      const respuesta: Anthropic.Beta.Messages.BetaMessageParam = { role: "assistant", content: resp.content as Anthropic.Beta.Messages.BetaContentBlockParam[] };
      historial.push(respuesta);
      await repo.anadirHistorial(leadId, respuesta);

      if (resp.stop_reason === "refusal") {
        return { texto: null, herramientas: usadas, rechazado: true };
      }

      const textoVuelta = resp.content
        .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      const util = soloParaElContacto(textoVuelta);
      if (util) escrito.push(util);
      const usos = resp.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
      if (resp.stop_reason !== "tool_use" || usos.length === 0) {
        return { texto: escrito.join("\n\n") || null, herramientas: usadas };
      }

      // En orden, no en paralelo: varias herramientas pueden tocar la misma ficha
      const resultados: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
      for (const u of usos) {
        usadas.push(u.name);
        try {
          const lead = await repo.lead(leadId);
          if (!lead) throw new Error("El contacto ya no existe");
          const salida = await ejecutar(this.ctx, lead, u.name, u.input);
          resultados.push({ type: "tool_result", tool_use_id: u.id, content: salida });
        } catch (err) {
          resultados.push({ type: "tool_result", tool_use_id: u.id, content: (err as Error).message, is_error: true });
        }
      }
      const msgResultados: Anthropic.Beta.Messages.BetaMessageParam = { role: "user", content: resultados };
      historial.push(msgResultados);
      await repo.anadirHistorial(leadId, msgResultados);
    }
    return { texto: escrito.join("\n\n") || null, herramientas: usadas };
  }
}
