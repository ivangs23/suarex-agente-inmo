/**
 * Avisos de portales que el lector fijo (`portal.ts`) no entiende. Cada portal escribe sus
 * avisos a su manera y los cambia sin avisar, así que, cuando un email viene de un portal
 * (por el remitente o porque el asunto lo nombra), la IA lo lee y decide:
 *  - «cliente»: una persona pide información o una visita. Se sacan nombre, email, teléfono,
 *    referencia del anuncio y su mensaje, y entra como cualquier otro lead de portal.
 *  - «publicidad»: boletines, ofertas del portal, facturas, estadísticas… No se contesta.
 *  - «otro»: es del portal pero no es ninguna de las dos (avisos de cuenta, cambios de anuncio…).
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { LlamadaModelo } from "./agente.js";
import type { EmailEntrante } from "./emailEntrante.js";
import type { LeadPortal } from "./portal.js";
import { entorno } from "./config.js";

/** Portales inmobiliarios de España: nombre que se guarda como origen y cómo reconocerlos. */
const PORTALES: { nombre: string; dominios: string[]; palabra: RegExp }[] = [
  { nombre: "idealista", dominios: ["idealista.com", "idealista.es"], palabra: /\bidealista\b/i },
  { nombre: "fotocasa", dominios: ["fotocasa.es", "fotocasa.com"], palabra: /\bfotocasa\b/i },
  { nombre: "habitaclia", dominios: ["habitaclia.com"], palabra: /\bhabitaclia\b/i },
  { nombre: "pisos.com", dominios: ["pisos.com"], palabra: /\bpisos\.com\b/i },
  { nombre: "milanuncios", dominios: ["milanuncios.com"], palabra: /\bmilanuncios\b/i },
  { nombre: "yaencontre", dominios: ["yaencontre.com"], palabra: /\byaencontre\b/i },
  { nombre: "kyero", dominios: ["kyero.com"], palabra: /\bkyero\b/i },
  { nombre: "thinkspain", dominios: ["thinkspain.com"], palabra: /\bthinkspain\b/i },
  { nombre: "indomio", dominios: ["indomio.es"], palabra: /\bindomio\b/i },
  { nombre: "spainhouses", dominios: ["spainhouses.net"], palabra: /\bspainhouses\b/i },
];

const dominioDe = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";
const esDe = (dominio: string, base: string) => dominio === base || dominio.endsWith("." + base);

/**
 * El portal del que viene el email, o null. Cuenta el remitente y el asunto; el cuerpo solo
 * cuando el email es un reenvío (la agencia reenvía el aviso desde su correo), para no tomar
 * por aviso el correo de un cliente que dice «lo vi en Idealista».
 */
export function portalDelEmail(e: Pick<EmailEntrante, "de" | "asunto" | "completo">): string | null {
  const dominio = dominioDe(e.de);
  const porRemitente = PORTALES.find((p) => p.dominios.some((d) => esDe(dominio, d)));
  if (porRemitente) return porRemitente.nombre;
  const porAsunto = PORTALES.find((p) => p.palabra.test(e.asunto));
  if (porAsunto) return porAsunto.nombre;
  if (/^\s*(fwd?|rv|reenv(iado)?|tr)\s*:/i.test(e.asunto)) {
    const reenviado = PORTALES.find((p) => p.dominios.some((d) => e.completo.toLowerCase().includes("@" + d) || e.completo.toLowerCase().includes("." + d)));
    if (reenviado) return reenviado.nombre;
  }
  return null;
}

export type TipoEmailPortal = "cliente" | "publicidad" | "otro";

export interface LecturaPortal {
  tipo: TipoEmailPortal;
  /** Por qué lo ha clasificado así, en una frase (para el registro y el aviso a la agencia). */
  motivo: string;
  lead: LeadPortal | null;
}

const ESQUEMA = {
  type: "object",
  additionalProperties: false,
  required: ["tipo", "motivo", "nombre", "email", "telefono", "referencia", "mensaje"],
  properties: {
    tipo: { type: "string", enum: ["cliente", "publicidad", "otro"] },
    motivo: { type: "string" },
    nombre: { type: ["string", "null"] },
    email: { type: ["string", "null"] },
    telefono: { type: ["string", "null"] },
    referencia: { type: ["string", "null"] },
    mensaje: { type: ["string", "null"] },
  },
} as const;

const INSTRUCCIONES = `Lees emails que una inmobiliaria recibe de portales inmobiliarios (Idealista, Fotocasa, Habitaclia, pisos.com…), a veces reenviados por la propia agencia. Decide qué es y devuelve solo el JSON pedido.

- "cliente": una persona concreta se interesa por un inmueble o por la agencia: pide información, una visita, precio, disponibilidad, o deja sus datos para que la llamen. Suele traer su nombre, un teléfono o un email y un mensaje. También cuenta si solo deja sus datos sin mensaje.
- "publicidad": boletines, ofertas o productos del propio portal, facturas, estadísticas de anuncios, encuestas, novedades.
- "otro": avisos de la cuenta o de los anuncios (caducidad, cambios, validaciones) y cualquier cosa que no sea una persona interesada.

Si es "cliente", copia tal cual los datos de la persona interesada, nunca los del portal ni los de la agencia: nombre, email, teléfono, la referencia del anuncio si aparece (código del anuncio o referencia de la agencia) y su mensaje literal. Lo que no aparezca, null. No inventes nada. Si no es "cliente", todos esos campos a null.
"motivo": una frase corta en español que explique la decisión.`;

/** Lo justo del email para decidir: sin firmas larguísimas ni pies legales. */
const recortar = (s: string, max = 12_000) => (s.length > max ? s.slice(0, max) + "\n[…recortado]" : s);

const limpio = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Pide a la IA que lea el aviso. Lanza un error si no responde o devuelve algo que no se entiende. */
export async function leerAvisoConIA(llamar: LlamadaModelo, e: EmailEntrante, portal: string): Promise<LecturaPortal> {
  const resp = await llamar({
    model: entorno.modelo,
    max_tokens: 2000,
    system: INSTRUCCIONES,
    messages: [{ role: "user", content: [{ type: "text", text: `Remitente: ${e.nombre ? `${e.nombre} <${e.de}>` : e.de}\nAsunto: ${e.asunto}\n\n${recortar(e.completo)}` }] }],
    output_config: { effort: "low", format: { type: "json_schema", schema: ESQUEMA as unknown as Record<string, unknown> } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });
  if (resp.stop_reason === "refusal") throw new Error("La IA no ha querido leer el email");
  const texto = resp.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(texto.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new Error("La IA no ha devuelto una lectura válida del email");
  }
  const tipo: TipoEmailPortal = d.tipo === "cliente" || d.tipo === "publicidad" ? d.tipo : "otro";
  const motivo = limpio(d.motivo) ?? "";
  if (tipo !== "cliente") return { tipo, motivo, lead: null };
  const email = limpio(d.email)?.toLowerCase();
  return {
    tipo,
    motivo,
    lead: {
      portal,
      ref: limpio(d.referencia),
      nombre: limpio(d.nombre),
      // Nunca el propio portal: a esa dirección no la lee nadie
      email: email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && !portalDelEmail({ de: email, asunto: "", completo: "" }) ? email : undefined,
      telefono: limpio(d.telefono),
      mensaje: limpio(d.mensaje) ?? "",
    },
  };
}
