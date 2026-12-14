import type Anthropic from "@anthropic-ai/sdk";
import type { LlamadaModelo } from "../src/agente.js";

type Bloque = { texto?: string; herramienta?: { nombre: string; entrada: unknown } };

/** Modelo falso: devuelve respuestas preparadas en orden y guarda las peticiones recibidas. */
export function modeloFalso(guion: Bloque[][]) {
  const peticiones: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming[] = [];
  let n = 0;
  const llamar: LlamadaModelo = async (params) => {
    peticiones.push(structuredClone(params));
    const paso = guion[n++];
    if (!paso) throw new Error(`El guion no tiene paso ${n}`);
    const content = paso.map((b, i) =>
      b.herramienta
        ? { type: "tool_use", id: `tu_${n}_${i}`, name: b.herramienta.nombre, input: b.herramienta.entrada }
        : { type: "text", text: b.texto ?? "", citations: null },
    );
    const usaHerramienta = paso.some((b) => b.herramienta);
    return {
      id: `msg_${n}`,
      type: "message",
      role: "assistant",
      model: params.model,
      content,
      stop_reason: usaHerramienta ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 10 },
    } as unknown as Anthropic.Beta.Messages.BetaMessage;
  };
  return { llamar, peticiones, consumidos: () => n };
}

/** Lunes 14/12/2026 a las 10:00 en Madrid. */
export const LUNES_10H = new Date("2026-12-14T09:00:00Z");
