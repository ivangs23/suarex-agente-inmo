import crypto from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { entorno } from "./config.js";
import { normalizarTelefono } from "./repo.js";
import { postExterno } from "./redSegura.js";

/**
 * Envío real por WhatsApp Cloud API, email (SMTP) y webhook de CRM.
 * Si no hay credenciales en el entorno, no se envía nada fuera: la demo
 * muestra los mensajes en el simulador.
 */

export interface CredWhatsApp {
  phoneNumberId: string;
  token: string;
  /** Cuenta de WhatsApp Business (WABA): hace falta para gestionar plantillas. */
  wabaId?: string;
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
      ...(parametros.length ? { components: [{ type: "body", parameters: parametros.map((p) => ({ type: "text", text: p })) }] } : {}),
    },
  });
}

/** Envía una imagen por enlace: Meta la descarga de esa URL (tiene que ser pública y https). */
export async function whatsappImagen(cred: CredWhatsApp | null, telefono: string, url: string, pie?: string) {
  if (!cred) return { simulado: true };
  return graph(cred, {
    messaging_product: "whatsapp",
    to: normalizarTelefono(telefono),
    type: "image",
    image: { link: url, ...(pie ? { caption: pie } : {}) },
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

// ---------- Plantillas de mensaje (gestión en la cuenta de WhatsApp Business) ----------

export type CategoriaPlantilla = "UTILITY" | "MARKETING";

export interface PlantillaMeta {
  id: string;
  nombre: string;
  idioma: string;
  categoria: string;
  estado: string;
  texto: string;
  motivoRechazo?: string;
}

const urlGraph = (ruta: string) => `https://graph.facebook.com/${entorno.whatsapp.apiVersion}/${ruta}`;

async function graphJson(token: string, ruta: string, init: { method?: string; cuerpo?: unknown } = {}) {
  const r = await fetch(urlGraph(ruta), {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, ...(init.cuerpo !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.cuerpo !== undefined ? JSON.stringify(init.cuerpo) : undefined,
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = j?.error;
    throw new Error(e?.error_user_msg || e?.message || `Meta respondió ${r.status}`);
  }
  return j;
}

function exigirWaba(cred: CredWhatsApp): string {
  if (!cred.wabaId) throw new Error("Falta el ID de la cuenta de WhatsApp Business. Vuelve a conectar el número con «Conectar con Meta» o indícalo en el formulario.");
  return cred.wabaId;
}

/** Nombre válido para Meta: minúsculas, números y guiones bajos. */
export const nombrePlantillaValido = (n: string) => /^[a-z0-9_]{1,512}$/.test(n);

/** Valores de ejemplo que Meta exige para revisar una plantilla con variables {{1}}, {{2}}… */
export function ejemplosPlantilla(texto: string): string[] {
  const n = Math.max(0, ...[...texto.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])));
  const ejemplos = ["Marta", "el piso de la calle Mayor 12", "250.000 € en el centro", "jueves 18 a las 17:00", "Almendralejo"];
  return Array.from({ length: n }, (_, i) => ejemplos[i] ?? `dato ${i + 1}`);
}

export async function listarPlantillas(cred: CredWhatsApp): Promise<PlantillaMeta[]> {
  const waba = exigirWaba(cred);
  const j = await graphJson(cred.token, `${encodeURIComponent(waba)}/message_templates?fields=id,name,language,category,status,rejected_reason,components&limit=200`);
  return (j.data ?? []).map((t: any) => ({
    id: String(t.id),
    nombre: String(t.name),
    idioma: String(t.language ?? ""),
    categoria: String(t.category ?? ""),
    estado: String(t.status ?? ""),
    texto: String((t.components ?? []).find((c: any) => c.type === "BODY")?.text ?? ""),
    ...(t.rejected_reason && t.rejected_reason !== "NONE" ? { motivoRechazo: String(t.rejected_reason) } : {}),
  }));
}

export async function crearPlantilla(cred: CredWhatsApp, d: { nombre: string; texto: string; categoria: CategoriaPlantilla; idioma?: string }) {
  const waba = exigirWaba(cred);
  const ejemplos = ejemplosPlantilla(d.texto);
  const j = await graphJson(cred.token, `${encodeURIComponent(waba)}/message_templates`, {
    method: "POST",
    cuerpo: {
      name: d.nombre,
      language: d.idioma ?? entorno.whatsapp.idiomaPlantillas,
      category: d.categoria,
      components: [{ type: "BODY", text: d.texto, ...(ejemplos.length ? { example: { body_text: [ejemplos] } } : {}) }],
    },
  });
  return { id: String(j.id ?? ""), estado: String(j.status ?? "PENDING"), categoria: String(j.category ?? d.categoria) };
}

export async function borrarPlantilla(cred: CredWhatsApp, nombre: string) {
  const waba = exigirWaba(cred);
  await graphJson(cred.token, `${encodeURIComponent(waba)}/message_templates?name=${encodeURIComponent(nombre)}`, { method: "DELETE" });
}

// ---------- Alta del número con Embedded Signup ----------

/** Cambia el código que devuelve la ventana de Meta por un token de empresa de la agencia. */
export async function canjearCodigoMeta(codigo: string): Promise<string> {
  const { appId, appSecret } = entorno.whatsapp;
  if (!appId || !appSecret) throw new Error("Falta configurar META_APP_ID y WHATSAPP_APP_SECRET en el servidor");
  const qs = new URLSearchParams({ client_id: appId, client_secret: appSecret, code: codigo });
  const r = await fetch(urlGraph(`oauth/access_token?${qs}`));
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Meta no aceptó el código de alta: ${j?.error?.message ?? `HTTP ${r.status}`}`);
  return String(j.access_token);
}

/** Suscribe la app de SuarEx a la WABA para recibir sus mensajes en el webhook. */
export async function suscribirApp(cred: CredWhatsApp) {
  await graphJson(cred.token, `${encodeURIComponent(exigirWaba(cred))}/subscribed_apps`, { method: "POST", cuerpo: {} });
}

/** Registra el número en la Cloud API con un PIN de verificación en dos pasos. */
export async function registrarNumero(cred: CredWhatsApp, pin: string) {
  await graphJson(cred.token, `${encodeURIComponent(cred.phoneNumberId)}/register`, { method: "POST", cuerpo: { messaging_product: "whatsapp", pin } });
}

/**
 * Número compartido con la app WhatsApp Business (coexistencia): pide a Meta que mande la agenda
 * del móvil al webhook (`smb_app_state_sync`). Solo se puede pedir una vez y en las 24 h tras el alta.
 */
export async function sincronizarContactosApp(cred: CredWhatsApp) {
  await graphJson(cred.token, `${encodeURIComponent(cred.phoneNumberId)}/smb_app_data`, { method: "POST", cuerpo: { messaging_product: "whatsapp", sync_type: "smb_app_state_sync" } });
}

/** Contacto de la agenda de la app WhatsApp Business que llega al webhook `smb_app_state_sync`. */
export interface ContactoAgendaWA {
  phoneNumberId: string;
  telefono: string;
  nombre?: string;
  accion: "add" | "remove";
}

export function contactosAgendaWhatsApp(payload: any): ContactoAgendaWA[] {
  const res: ContactoAgendaWA[] = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      if (change?.field && change.field !== "smb_app_state_sync") continue;
      const v = change?.value;
      const phoneNumberId = String(v?.metadata?.phone_number_id ?? "");
      for (const s of v?.state_sync ?? []) {
        if (s?.type !== "contact" || !s.contact?.phone_number) continue;
        res.push({
          phoneNumberId,
          telefono: String(s.contact.phone_number),
          nombre: s.contact.full_name || s.contact.first_name || undefined,
          accion: s.action === "remove" ? "remove" : "add",
        });
      }
    }
  }
  return res;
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
  /** Foto o documento adjunto: se descarga de Meta con su id. */
  archivo?: { id: string; mime: string; nombre?: string };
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
        let archivo: MensajeEntranteWA["archivo"];
        if (m.type === "image" && m.image?.id) {
          archivo = { id: String(m.image.id), mime: String(m.image.mime_type ?? "image/jpeg") };
          texto = m.image.caption?.trim() || "[El contacto ha enviado una foto]";
        } else if (m.type === "document" && m.document?.id) {
          archivo = { id: String(m.document.id), mime: String(m.document.mime_type ?? "application/octet-stream"), nombre: m.document.filename };
          texto = m.document.caption?.trim() || `[El contacto ha enviado un documento${m.document.filename ? `: ${m.document.filename}` : ""}]`;
        } else if (m.type === "text") texto = m.text?.body;
        else if (m.type === "button") texto = m.button?.text;
        else if (m.type === "interactive") texto = m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title;
        else texto = `[El contacto ha enviado un mensaje de tipo ${m.type} que no se puede leer automáticamente]`;
        if (texto) res.push({ phoneNumberId, telefono: m.from, nombre: nombres.get(m.from), texto, idMeta: m.id, ...(archivo ? { archivo } : {}) });
      }
    }
  }
  return res;
}

/** Lo que el dueño escribe desde la app WhatsApp Business del móvil (webhook `smb_message_echoes`). */
export interface EcoWA {
  phoneNumberId: string;
  /** Contacto al que escribe el dueño. */
  telefono: string;
  texto: string;
  idMeta: string;
}

export function ecosWhatsApp(payload: any): EcoWA[] {
  const res: EcoWA[] = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      if (change?.field && change.field !== "smb_message_echoes") continue;
      const v = change?.value;
      const phoneNumberId = String(v?.metadata?.phone_number_id ?? "");
      for (const m of v?.message_echoes ?? []) {
        if (!m?.to) continue;
        const cuerpo = m[m.type] ?? {};
        const texto = m.type === "text" ? m.text?.body : cuerpo.caption || `[${m.type === "image" ? "Foto" : m.type === "document" ? "Documento" : "Mensaje"} enviado desde el móvil]`;
        res.push({ phoneNumberId, telefono: String(m.to), texto: String(texto ?? ""), idMeta: String(m.id ?? "") });
      }
    }
  }
  return res;
}

/** Tamaño máximo que se descarga de un archivo del cliente. */
export const MAX_ARCHIVO = 10 * 1024 * 1024;

/** Descarga una foto o documento que ha llegado por WhatsApp (dos pasos: url temporal y bytes). */
export async function descargarMediaWhatsApp(cred: CredWhatsApp, id: string): Promise<{ datos: Buffer; mime: string }> {
  const auth = { Authorization: `Bearer ${cred.token}` };
  const r = await fetch(`https://graph.facebook.com/${entorno.whatsapp.apiVersion}/${id}`, { headers: auth });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.url) throw new Error(`WhatsApp media ${r.status}: ${j?.error?.message ?? "sin url"}`);
  if (Number(j.file_size) > MAX_ARCHIVO) throw new Error("El archivo es demasiado grande");
  const b = await fetch(j.url, { headers: auth });
  if (!b.ok) throw new Error(`WhatsApp media ${b.status}`);
  const datos = Buffer.from(await b.arrayBuffer());
  if (datos.length > MAX_ARCHIVO) throw new Error("El archivo es demasiado grande");
  return { datos, mime: String(j.mime_type ?? b.headers.get("content-type") ?? "application/octet-stream").split(";")[0] };
}

/** Id que Meta asigna al mensaje enviado (no lo hay si el envío es simulado). */
export function idEnviado(r: unknown): string | undefined {
  const id = (r as any)?.messages?.[0]?.id;
  return typeof id === "string" ? id : undefined;
}

export interface EstadoWA {
  phoneNumberId: string;
  idMeta: string;
  estado: string;
  error?: string;
}

/** Avisos de entrega del webhook de WhatsApp (sent, delivered, read, failed). */
export function estadosWhatsApp(payload: any): EstadoWA[] {
  const res: EstadoWA[] = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const v = change?.value;
      const phoneNumberId = String(v?.metadata?.phone_number_id ?? "");
      for (const st of v?.statuses ?? []) {
        if (!st?.id || !st?.status) continue;
        const e = st.errors?.[0];
        const error = e ? String(e.error_data?.details ?? e.message ?? e.title ?? `código ${e.code}`) : undefined;
        res.push({ phoneNumberId, idMeta: String(st.id), estado: String(st.status), ...(error ? { error } : {}) });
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
    // Solo a una dirección https pública, sin seguir redirecciones (evita usar el webhook para
    // llegar a la red interna del servidor) y con 10 s como mucho
    await postExterno(url, JSON.stringify({ evento, datos, en: new Date().toISOString() }));
  } catch (err) {
    console.error("[crm] no se pudo notificar:", (err as Error).message);
  }
}

export function rellenarPlantilla(texto: string, parametros: string[]) {
  return texto.replace(/\{\{(\d+)\}\}/g, (_, n) => parametros[Number(n) - 1] ?? "");
}

// ---------- Telegram (Bot API) ----------

/** Cada agencia conecta su propio bot, creado con @BotFather. */
async function telegramApi(token: string, metodo: string, cuerpo?: unknown): Promise<any> {
  const r = await fetch(`https://api.telegram.org/bot${token}/${metodo}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo ?? {}),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) {
    const e = new Error(`Telegram ${metodo}: ${j.description ?? `HTTP ${r.status}`}`) as Error & { codigo?: number };
    e.codigo = j.error_code ?? r.status;
    throw e;
  }
  return j.result;
}

/** Descarga una foto o documento que ha llegado al bot. */
export async function descargarArchivoTelegram(token: string, fileId: string): Promise<{ datos: Buffer }> {
  const f = await telegramApi(token, "getFile", { file_id: fileId });
  if (Number(f.file_size) > MAX_ARCHIVO) throw new Error("El archivo es demasiado grande");
  const r = await fetch(`https://api.telegram.org/file/bot${token}/${f.file_path}`);
  if (!r.ok) throw new Error(`Telegram archivo ${r.status}`);
  const datos = Buffer.from(await r.arrayBuffer());
  if (datos.length > MAX_ARCHIVO) throw new Error("El archivo es demasiado grande");
  return { datos };
}

/** Comprueba el token con getMe. Devuelve el usuario del bot (sin @). */
export async function comprobarTelegram(token: string): Promise<{ bot: string; nombre: string }> {
  try {
    const yo = await telegramApi(token, "getMe");
    return { bot: yo.username, nombre: yo.first_name ?? "" };
  } catch (e) {
    const codigo = (e as { codigo?: number }).codigo;
    throw new Error(codigo === 401 || codigo === 404 ? "Telegram no reconoce ese token. Cópialo entero desde @BotFather." : (e as Error).message);
  }
}

/** Apunta el bot a nuestra URL. Telegram manda el secreto en la cabecera X-Telegram-Bot-Api-Secret-Token. */
export async function configurarWebhookTelegram(token: string, url: string, secreto: string) {
  await telegramApi(token, "setWebhook", { url, secret_token: secreto, allowed_updates: ["message"], drop_pending_updates: true });
}

export async function quitarWebhookTelegram(token: string) {
  await telegramApi(token, "deleteWebhook", {});
}

/**
 * Envía texto. El asistente escribe *negrita* al estilo WhatsApp, que en el Markdown de Telegram
 * también es negrita; si Telegram no puede interpretar el formato, se reenvía como texto plano.
 */
export async function telegramTexto(token: string | null, chatId: string, texto: string) {
  if (!token) return { simulado: true };
  try {
    return await telegramApi(token, "sendMessage", { chat_id: chatId, text: texto, parse_mode: "Markdown", link_preview_options: { is_disabled: true } });
  } catch (e) {
    if ((e as { codigo?: number }).codigo !== 400) throw e;
    return telegramApi(token, "sendMessage", { chat_id: chatId, text: texto, link_preview_options: { is_disabled: true } });
  }
}

/** Envía fotos por enlace (Telegram las descarga). De 2 a 10 van juntas en un álbum. */
export async function telegramFotos(token: string | null, chatId: string, urls: string[], pie?: string) {
  if (!token || !urls.length) return { simulado: true };
  if (urls.length === 1) return telegramApi(token, "sendPhoto", { chat_id: chatId, photo: urls[0], ...(pie ? { caption: pie } : {}) });
  const media = urls.slice(0, 10).map((u, n) => ({ type: "photo", media: u, ...(n === 0 && pie ? { caption: pie } : {}) }));
  return telegramApi(token, "sendMediaGroup", { chat_id: chatId, media });
}

export interface MensajeEntranteTG {
  chatId: string;
  nombre?: string;
  texto: string;
  /** Si el contacto comparte su número con el botón de Telegram. */
  telefono?: string;
  /** El texto tal cual llegó (para los comandos del equipo, como /start equipo-CODIGO). */
  crudo?: string;
  /** Foto o documento adjunto (file_id de Telegram). */
  archivo?: { id: string; mime: string; nombre?: string };
}

/** Extrae el mensaje de un update de Telegram. Solo chats privados: el bot no atiende grupos. */
export function mensajeTelegram(update: any): MensajeEntranteTG | null {
  const m = update?.message;
  if (!m?.chat || m.chat.type !== "private") return null;
  const nombre = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || undefined;
  const base: { chatId: string; nombre?: string; crudo?: string } = { chatId: String(m.chat.id), nombre };
  if (m.contact?.phone_number) {
    return { ...base, telefono: String(m.contact.phone_number), texto: `[El contacto ha compartido su teléfono: ${m.contact.phone_number}]` };
  }
  if (typeof m.text === "string") {
    base.crudo = m.text;
    // /start es lo primero que manda Telegram al abrir el bot (a veces con un parámetro, p. ej. la referencia de un piso)
    const inicio = m.text.match(/^\/start(?:\s+(\S+))?/);
    if (inicio) return { ...base, texto: inicio[1] ? `Hola, me interesa el inmueble ${inicio[1]}` : "Hola" };
    return { ...base, texto: m.text };
  }
  if (Array.isArray(m.photo) && m.photo.length) {
    // Telegram manda varias resoluciones: la última es la mayor
    const mayor = m.photo.at(-1);
    return { ...base, texto: m.caption?.trim() || "[El contacto ha enviado una foto]", archivo: { id: String(mayor.file_id), mime: "image/jpeg" } };
  }
  if (m.document?.file_id) {
    const nombre = m.document.file_name as string | undefined;
    return { ...base, texto: m.caption?.trim() || `[El contacto ha enviado un documento${nombre ? `: ${nombre}` : ""}]`, archivo: { id: String(m.document.file_id), mime: String(m.document.mime_type ?? "application/octet-stream"), nombre } };
  }
  const tipo = ["photo", "voice", "audio", "video", "document", "sticker", "location"].find((k) => k in m) ?? "desconocido";
  return { ...base, texto: `[El contacto ha enviado un mensaje de tipo ${tipo} que no se puede leer automáticamente]` };
}

// ---------- Facebook Messenger e Instagram (Messenger Platform, con la app de Meta de SuarEx) ----------

/** Página de Facebook de la agencia: su token sirve para Messenger y para la cuenta de Instagram vinculada. */
export interface CredPaginaMeta {
  paginaId: string;
  token: string;
  instagramId?: string | null;
}

export type CanalSocial = "messenger" | "instagram";

/** Permisos que se piden a la agencia al conectar su página (los mismos que hay que pasar en la revisión de Meta). */
export const PERMISOS_PAGINA = [
  "pages_show_list",
  "pages_manage_metadata",
  "pages_messaging",
  "pages_read_engagement",
  "instagram_basic",
  "instagram_manage_messages",
  "business_management",
] as const;

/** Largo máximo de un mensaje: Messenger admite 2000 caracteres e Instagram 1000. */
const MAX_TEXTO_SOCIAL: Record<CanalSocial, number> = { messenger: 2000, instagram: 1000 };

/** Parte un texto largo en trozos que el canal acepta, cortando por párrafos o frases. */
export function trocearTexto(texto: string, max: number): string[] {
  const trozos: string[] = [];
  let resto = texto.trim();
  while (resto.length > max) {
    const ventana = resto.slice(0, max);
    const corte = Math.max(ventana.lastIndexOf("\n\n"), ventana.lastIndexOf("\n"), ventana.lastIndexOf(". ") + 1, ventana.lastIndexOf(" "));
    const n = corte > max / 2 ? corte : max;
    trozos.push(resto.slice(0, n).trim());
    resto = resto.slice(n).trim();
  }
  if (resto) trozos.push(resto);
  return trozos;
}

async function enviarSocial(cred: CredPaginaMeta, destinatario: string, mensaje: unknown) {
  const r = await graphJson(cred.token, `${encodeURIComponent(cred.paginaId)}/messages`, {
    method: "POST",
    cuerpo: { recipient: { id: destinatario }, messaging_type: "RESPONSE", message: mensaje },
  }).catch((e: Error) => {
    throw new Error(`Meta (Messenger/Instagram): ${e.message}`);
  });
  return r as { recipient_id?: string; message_id?: string };
}

/** Envía texto por Messenger o por Instagram. Sin credenciales (demo) no sale nada. */
export async function socialTexto(cred: CredPaginaMeta | null, canal: CanalSocial, destinatario: string, texto: string) {
  if (!cred) return { simulado: true };
  let ultimo: { message_id?: string } = {};
  for (const t of trocearTexto(texto, MAX_TEXTO_SOCIAL[canal])) ultimo = await enviarSocial(cred, destinatario, { text: t });
  return ultimo;
}

/** Envía una imagen por enlace (Meta la descarga: tiene que ser pública y https). */
export async function socialImagen(cred: CredPaginaMeta | null, destinatario: string, url: string) {
  if (!cred) return { simulado: true };
  return enviarSocial(cred, destinatario, { attachment: { type: "image", payload: { url, is_reusable: false } } });
}

/** Id que Meta asigna al mensaje enviado por Messenger o Instagram. */
export function idEnviadoSocial(r: unknown): string | undefined {
  const id = (r as any)?.message_id;
  return typeof id === "string" ? id : undefined;
}

/** Cambia el token corto que da el inicio de sesión de Facebook por uno de larga duración. */
export async function tokenLargoMeta(tokenCorto: string): Promise<string> {
  const { appId, appSecret } = entorno.whatsapp;
  if (!appId || !appSecret) throw new Error("Falta configurar META_APP_ID y WHATSAPP_APP_SECRET en el servidor");
  const qs = new URLSearchParams({ grant_type: "fb_exchange_token", client_id: appId, client_secret: appSecret, fb_exchange_token: tokenCorto });
  const j = await graphJson(tokenCorto, `oauth/access_token?${qs}`);
  if (!j.access_token) throw new Error("Meta no ha devuelto el token de acceso");
  return String(j.access_token);
}

export interface PaginaMeta {
  id: string;
  nombre: string;
  token: string;
  instagramId: string | null;
  instagramUsuario: string | null;
}

/** Páginas de Facebook que la persona ha autorizado, con su cuenta de Instagram profesional si la tienen. */
export async function paginasMeta(tokenUsuario: string): Promise<PaginaMeta[]> {
  const j = await graphJson(tokenUsuario, "me/accounts?fields=id,name,access_token,instagram_business_account%7Bid,username%7D&limit=100");
  return (j.data ?? [])
    .filter((p: any) => p?.id && p?.access_token)
    .map((p: any) => ({
      id: String(p.id),
      nombre: String(p.name ?? ""),
      token: String(p.access_token),
      instagramId: p.instagram_business_account?.id ? String(p.instagram_business_account.id) : null,
      instagramUsuario: p.instagram_business_account?.username ? String(p.instagram_business_account.username) : null,
    }));
}

/** Suscribe la app de SuarEx a la página para recibir sus mensajes (y los de su Instagram) en el webhook. */
export async function suscribirPagina(cred: CredPaginaMeta) {
  await graphJson(cred.token, `${encodeURIComponent(cred.paginaId)}/subscribed_apps?subscribed_fields=messages,messaging_postbacks`, { method: "POST", cuerpo: {} });
}

export async function desuscribirPagina(cred: CredPaginaMeta) {
  await graphJson(cred.token, `${encodeURIComponent(cred.paginaId)}/subscribed_apps`, { method: "DELETE" });
}

/** Nombre del contacto (Messenger: nombre y apellidos; Instagram: nombre o @usuario). Si Meta no lo da, nada. */
export async function perfilSocial(cred: CredPaginaMeta | null, canal: CanalSocial, id: string): Promise<string | undefined> {
  if (!cred) return undefined;
  try {
    const campos = canal === "instagram" ? "name,username" : "first_name,last_name";
    const j = await graphJson(cred.token, `${encodeURIComponent(id)}?fields=${campos}`);
    const nombre = canal === "instagram" ? j.name || (j.username ? `@${j.username}` : "") : [j.first_name, j.last_name].filter(Boolean).join(" ");
    return nombre || undefined;
  } catch {
    return undefined;
  }
}

export interface MensajeEntranteSocial {
  canal: CanalSocial;
  /** Página de Facebook (Messenger) o cuenta de Instagram que recibe el mensaje: dice de qué agencia es. */
  destinoId: string;
  /** Id del contacto en esa página o cuenta (PSID o IGSID). */
  remitenteId: string;
  texto: string;
  idMeta: string;
  /** Foto o documento adjunto: Meta da un enlace temporal para descargarlo. */
  archivo?: { url: string; mime: string; nombre?: string };
}

const TIPOS_ADJUNTO: Record<string, string> = { image: "una foto", video: "un vídeo", audio: "un audio", file: "un documento", sticker: "un sticker" };

/**
 * Mensajes entrantes del webhook de Messenger (object "page") e Instagram (object "instagram").
 * Se ignoran los ecos de lo que envía la propia página, las lecturas y las reacciones.
 */
export function mensajesSociales(payload: any): MensajeEntranteSocial[] {
  const canal: CanalSocial | null = payload?.object === "page" ? "messenger" : payload?.object === "instagram" ? "instagram" : null;
  if (!canal) return [];
  const res: MensajeEntranteSocial[] = [];
  for (const entry of payload?.entry ?? []) {
    const destinoId = String(entry?.id ?? "");
    for (const ev of entry?.messaging ?? []) {
      const remitenteId = String(ev?.sender?.id ?? "");
      if (!remitenteId || remitenteId === destinoId) continue;
      const m = ev?.message;
      if (m) {
        if (m.is_echo || m.is_deleted || !m.mid) continue;
        const adj = (m.attachments ?? []).find((a: any) => a?.payload?.url);
        let texto: string | undefined = typeof m.text === "string" && m.text.trim() ? m.text : undefined;
        let archivo: MensajeEntranteSocial["archivo"];
        if (adj && (adj.type === "image" || adj.type === "file")) {
          archivo = { url: String(adj.payload.url), mime: adj.type === "image" ? "image/jpeg" : "application/octet-stream", ...(adj.payload.title ? { nombre: String(adj.payload.title) } : {}) };
          texto ??= adj.type === "image" ? "[El contacto ha enviado una foto]" : "[El contacto ha enviado un documento]";
        } else if (adj) {
          texto ??= adj.type === "share" || adj.type === "ig_reel" || adj.type === "story_mention"
            ? `[El contacto ha compartido una publicación: ${adj.payload.url}]`
            : `[El contacto ha enviado ${TIPOS_ADJUNTO[adj.type] ?? "un adjunto"} que no se puede leer automáticamente]`;
        }
        if (m.is_unsupported) texto ??= "[El contacto ha enviado un mensaje que no se puede leer automáticamente]";
        if (m.reply_to?.story?.url) texto = `[Responde a una historia de la agencia] ${texto ?? ""}`.trim();
        if (texto) res.push({ canal, destinoId, remitenteId, texto, idMeta: String(m.mid), ...(archivo ? { archivo } : {}) });
      } else if (ev?.postback && (ev.postback.title || ev.postback.payload)) {
        // Botones de la página (p. ej. «Empezar» o las preguntas frecuentes de Instagram)
        const id = String(ev.postback.mid ?? `pb:${remitenteId}:${ev.timestamp ?? ""}`);
        res.push({ canal, destinoId, remitenteId, texto: String(ev.postback.title || ev.postback.payload), idMeta: id });
      }
    }
  }
  return res;
}

/** Solo se descargan adjuntos de los servidores de Meta (el enlace viene en el webhook firmado). */
const HOSTS_ADJUNTOS_META = /(^|\.)(fbcdn\.net|fbsbx\.com|facebook\.com|cdninstagram\.com|instagram\.com)$/i;

/** Descarga la foto o el documento que ha llegado por Messenger o Instagram. */
export async function descargarAdjuntoSocial(url: string): Promise<{ datos: Buffer; mime: string }> {
  const u = new URL(url);
  if (u.protocol !== "https:" || !HOSTS_ADJUNTOS_META.test(u.hostname)) throw new Error("El adjunto no viene de Meta");
  const r = await fetch(u, { redirect: "follow" });
  if (!r.ok) throw new Error(`Adjunto de Meta ${r.status}`);
  if (Number(r.headers.get("content-length")) > MAX_ARCHIVO) throw new Error("El archivo es demasiado grande");
  const datos = Buffer.from(await r.arrayBuffer());
  if (datos.length > MAX_ARCHIVO) throw new Error("El archivo es demasiado grande");
  return { datos, mime: String(r.headers.get("content-type") ?? "application/octet-stream").split(";")[0] };
}
