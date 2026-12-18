import crypto from "node:crypto";
/**
 * Normaliza el email entrante de los proveedores habituales al formato del motor.
 * Acepta el formato propio ({from, fromName, subject, text}), Postmark Inbound,
 * CloudMailin (JSON) y Mailgun Routes (formulario). Además quita las citas de
 * respuestas anteriores y detecta respuestas automáticas para no entrar en bucle.
 */

export interface EmailEntrante {
  de: string;
  nombre?: string;
  asunto: string;
  /** Solo lo nuevo (sin el hilo citado): es lo que lee el asistente. */
  texto: string;
  /** El cuerpo entero: para detectar y leer avisos de portales, aunque vengan reenviados. */
  completo: string;
  /** Respuesta automática (fuera de la oficina, rebote…): no se contesta. */
  automatico: boolean;
}

/** «Laura Gómez <laura@x.com>» → { email, nombre } */
export function leerDireccion(s: string | undefined): { email: string; nombre?: string } {
  if (!s) return { email: "" };
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { email: m[2].trim().toLowerCase(), nombre: m[1].trim() || undefined };
  return { email: s.trim().toLowerCase() };
}

/** HTML a texto plano, suficiente para emails (sin dependencias). */
export function htmlATexto(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const INICIO_CITA = [
  /^El .{5,200} escribió:\s*$/i,
  /^On .{5,200} wrote:\s*$/i,
  /^-{2,}\s*(Mensaje original|Original Message)\s*-{2,}\s*$/i,
  /^(De|From):\s.+$/i, // cabecera de reenvío/respuesta de Outlook
  /^_{10,}\s*$/, // separador de Outlook
];

/** Deja solo lo nuevo de una respuesta: corta en la primera cita del hilo anterior. */
export function quitarCitas(texto: string): string {
  const lineas = texto.replace(/\r\n?/g, "\n").split("\n");
  const fin = lineas.findIndex((l, i) => i > 0 && (INICIO_CITA.some((r) => r.test(l.trim())) || (/^>/.test(l) && lineas.slice(i).every((x) => !x.trim() || /^>/.test(x)))));
  const util = (fin > 0 ? lineas.slice(0, fin) : lineas).join("\n").trim();
  return util || texto.trim();
}

const REMITENTE_AUTOMATICO = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?)[@+.-]/i;

type Cabeceras = Record<string, string>;

function cabecerasDe(body: any): Cabeceras {
  const c: Cabeceras = {};
  // Postmark: [{Name, Value}]
  if (Array.isArray(body?.Headers)) for (const h of body.Headers) c[String(h.Name).toLowerCase()] = String(h.Value);
  // CloudMailin: { headers: { subject, from, ... } }
  if (body?.headers && typeof body.headers === "object" && !Array.isArray(body.headers)) {
    for (const [k, v] of Object.entries(body.headers)) c[k.toLowerCase()] = Array.isArray(v) ? String(v[0]) : String(v);
  }
  // Mailgun: message-headers = JSON [[nombre, valor], ...]
  if (typeof body?.["message-headers"] === "string") {
    try {
      for (const [k, v] of JSON.parse(body["message-headers"])) c[String(k).toLowerCase()] = String(v);
    } catch {}
  }
  return c;
}

export function normalizarEmailEntrante(body: any): EmailEntrante | null {
  if (!body || typeof body !== "object") return null;
  const cab = cabecerasDe(body);

  const dir = leerDireccion(body.FromFull?.Email ? `${body.FromFull.Name ?? ""} <${body.FromFull.Email}>` : body.from ?? body.From ?? cab.from ?? body.sender ?? body.envelope?.from);
  if (!dir.email.includes("@")) return null;
  const nombre = body.fromName ?? body.FromName ?? body.FromFull?.Name ?? dir.nombre;
  const asunto = String(body.subject ?? body.Subject ?? cab.subject ?? "");

  // Mailgun ya da el texto sin citas; si no, se quitan aquí
  const plano = body["stripped-text"] ?? body.text ?? body.TextBody ?? body.plain ?? body["body-plain"];
  const html = body.html ?? body.HtmlBody ?? body["body-html"];
  const crudo = typeof plano === "string" && plano.trim() ? plano : typeof html === "string" ? htmlATexto(html) : "";
  const texto = body["stripped-text"] ? String(crudo).trim() : quitarCitas(String(crudo));

  const auto = (cab["auto-submitted"] ?? "no").toLowerCase();
  const precedencia = (cab.precedence ?? "").toLowerCase();
  const automatico =
    REMITENTE_AUTOMATICO.test(dir.email) ||
    auto !== "no" ||
    ["auto_reply", "bulk", "junk"].includes(precedencia) ||
    "x-autoreply" in cab ||
    "x-autorespond" in cab ||
    /^(respuesta autom[aá]tica|fuera de la oficina|out of office|automatic reply|auto(matic)?[ -]?reply|undeliverable|delivery status notification)/i.test(asunto);

  return { de: dir.email, nombre: nombre || undefined, asunto, texto, completo: String(crudo).trim(), automatico };
}

/** Margen para la hora de la firma de Mailgun: un aviso más viejo (o del futuro) no vale. */
const MARGEN_FIRMA_MS = 15 * 60_000;

/**
 * Comprueba la firma que Mailgun añade a cada envío a un webhook o ruta (campos timestamp, token y
 * signature; HMAC-SHA256 de timestamp+token con la «HTTP webhook signing key»). Acepta los campos
 * sueltos (rutas con forward) o dentro de «signature» (webhooks de eventos).
 */
export function firmaMailgun(body: any, clave: string, ahoraMs: number): { ok: true; token: string } | { ok: false; motivo: string } {
  const f = body?.signature && typeof body.signature === "object" ? body.signature : body ?? {};
  const timestamp = String(f.timestamp ?? "");
  const token = String(f.token ?? "");
  const firma = String(f.signature ?? "");
  if (!/^\d{9,11}$/.test(timestamp) || token.length < 20 || !/^[0-9a-f]{64}$/i.test(firma)) return { ok: false, motivo: "sin firma" };
  if (Math.abs(ahoraMs - Number(timestamp) * 1000) > MARGEN_FIRMA_MS) return { ok: false, motivo: "firma caducada" };
  const esperada = crypto.createHmac("sha256", clave).update(timestamp + token).digest();
  const recibida = Buffer.from(firma, "hex");
  if (recibida.length !== esperada.length || !crypto.timingSafeEqual(recibida, esperada)) return { ok: false, motivo: "firma no válida" };
  return { ok: true, token };
}
