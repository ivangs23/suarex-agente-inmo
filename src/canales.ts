import crypto from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { entorno } from "./config.js";
import { normalizarTelefono } from "./repo.js";

/**
 * Envío real por WhatsApp Cloud API, email (SMTP) y webhook de CRM.
 * Si no hay credenciales en el entorno, no se envía nada fuera: la demo
 * muestra los mensajes en el simulador.
 */

export interface CredWhatsApp {
  phoneNumberId: string;
  token: string;
}

export async function whatsappTexto(cred: CredWhatsApp | null, telefono: string, texto: string) {
  if (!cred) return { simulado: true };
  return graph(cred, {
    messaging_product: "whatsapp",
    to: normalizarTelefono(telefono),
    type: "text",
    text: { body: texto, preview_url: false },
  });
}

export async function whatsappPlantilla(cred: CredWhatsApp | null, telefono: string, nombre: string, parametros: string[]) {
  if (!cred) return { simulado: true };
  return graph(cred, {
    messaging_product: "whatsapp",
    to: normalizarTelefono(telefono),
    type: "template",
    template: {
      name: nombre,
      language: { code: entorno.whatsapp.idiomaPlantillas },
      components: [{ type: "body", parameters: parametros.map((p) => ({ type: "text", text: p })) }],
    },
  });
}

/** Comprueba que el token tiene acceso a ese número y devuelve cómo lo ve Meta. */
export async function comprobarWhatsApp(cred: CredWhatsApp): Promise<{ numero: string; nombre: string; calidad?: string }> {
  const url = `https://graph.facebook.com/${entorno.whatsapp.apiVersion}/${encodeURIComponent(cred.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${cred.token}` } });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = j?.error?.message ?? `HTTP ${r.status}`;
    throw new Error(/token/i.test(m) ? `Meta rechaza el token: ${m}` : `Meta no reconoce ese número para este token: ${m}`);
  }
  return { numero: j.display_phone_number ?? cred.phoneNumberId, nombre: j.verified_name ?? "", calidad: j.quality_rating };
}

async function graph(cred: CredWhatsApp, cuerpo: unknown) {
  const r = await fetch(`https://graph.facebook.com/${entorno.whatsapp.apiVersion}/${cred.phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cred.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo),
  });
  if (!r.ok) throw new Error(`WhatsApp API ${r.status}: ${await r.text()}`);
  return r.json();
}

/** Comprueba la firma X-Hub-Signature-256 que Meta añade a cada webhook. */
export function firmaWhatsAppValida(cuerpoCrudo: Buffer, firma: string | undefined, secreto = entorno.whatsapp.appSecret): boolean {
  if (!secreto) return process.env.NODE_ENV !== "production"; // sin secreto solo se acepta en desarrollo
  if (!firma?.startsWith("sha256=")) return false;
  const esperada = crypto.createHmac("sha256", secreto).update(cuerpoCrudo).digest("hex");
  const a = Buffer.from(firma.slice(7));
  const b = Buffer.from(esperada);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Extrae los mensajes de texto entrantes del payload del webhook de WhatsApp Cloud API. */
export interface MensajeEntranteWA {
  phoneNumberId: string;
  telefono: string;
  nombre?: string;
  texto: string;
  idMeta: string;
}

export function mensajesWhatsApp(payload: any): MensajeEntranteWA[] {
  const res: MensajeEntranteWA[] = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const v = change?.value;
      // Número de la agencia que recibe el mensaje: así se sabe de qué cliente es
      const phoneNumberId = String(v?.metadata?.phone_number_id ?? "");
      const nombres = new Map<string, string>((v?.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
      for (const m of v?.messages ?? []) {
        let texto: string | undefined;
        if (m.type === "text") texto = m.text?.body;
        else if (m.type === "button") texto = m.button?.text;
        else if (m.type === "interactive") texto = m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title;
        else texto = `[El contacto ha enviado un mensaje de tipo ${m.type} que no se puede leer automáticamente]`;
        if (texto) res.push({ phoneNumberId, telefono: m.from, nombre: nombres.get(m.from), texto, idMeta: m.id });
      }
    }
  }
  return res;
}

let transporte: Transporter | null = null;

export async function enviarEmail(d: { para: string; asunto: string; texto: string; nombreRemitente: string; responderA?: string }) {
  if (!entorno.email.activo) return { simulado: true };
  transporte ??= nodemailer.createTransport({
    host: entorno.email.host,
    port: entorno.email.port,
    secure: entorno.email.port === 465,
    auth: entorno.email.user ? { user: entorno.email.user, pass: entorno.email.pass } : undefined,
  });
  return transporte.sendMail({
    from: { name: d.nombreRemitente, address: entorno.email.from },
    replyTo: d.responderA,
    to: d.para,
    subject: d.asunto,
    text: d.texto,
  });
}

/** Envía cada evento relevante a un webhook (Zapier, Make, n8n o el CRM del cliente). */
export async function notificarCrm(url: string | undefined, evento: string, datos: unknown) {
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ evento, datos, en: new Date().toISOString() }),
    });
  } catch (err) {
    console.error("[crm] no se pudo notificar:", (err as Error).message);
  }
}

export function rellenarPlantilla(texto: string, parametros: string[]) {
  return texto.replace(/\{\{(\d+)\}\}/g, (_, n) => parametros[Number(n) - 1] ?? "");
}
