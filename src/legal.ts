import type { Agencia } from "./tipos.js";
import { entorno } from "./config.js";

/**
 * Política de privacidad de cada agencia para las personas que escriben al asistente.
 * Responsable: la agencia. Encargado del tratamiento: SuarEx (con sus subencargados).
 * Es una plantilla: la agencia rellena sus datos en Configuración > Datos legales.
 */

export const CONSERVACION_MESES_POR_DEFECTO = 12;

export function urlPrivacidad(ag: Pick<Agencia, "slug" | "config">) {
  return ag.config.politicaPrivacidadUrl?.trim() || `${entorno.urlBase}/privacidad/${ag.slug}`;
}

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const pendiente = (s: string | undefined, que: string) => (s?.trim() ? esc(s.trim()) : `<span class="pendiente">[${que} pendiente]</span>`);

/** «A», «A y B», «A, B e Instagram» (en español, «e» delante de palabra que empieza por i). */
function enumerar(xs: string[]) {
  if (xs.length < 2) return xs.join("");
  const ultimo = xs.at(-1)!;
  return `${xs.slice(0, -1).join(", ")} ${/^[iI]/.test(ultimo) ? "e" : "y"} ${ultimo}`;
}

export function paginaPrivacidad(ag: Agencia, opciones: { canales: { whatsapp: boolean; telegram: boolean; messenger?: boolean; instagram?: boolean } }) {
  const l = ag.config.legal ?? { titular: "", nif: "", direccion: "", email: "" };
  const s = entorno.suarex;
  const encargado = esc(s.nombreComercial) + ([s.titular, s.nif && `NIF ${s.nif}`, s.direccion].filter(Boolean).length
    ? ` (${[s.titular, s.nif && `NIF ${s.nif}`, s.direccion].filter(Boolean).map(esc).join(", ")}${s.email ? `, ${esc(s.email)}` : ""})`
    : "");
  const meses = ag.config.conservacionMeses ?? CONSERVACION_MESES_POR_DEFECTO;
  const asistente = ag.config.asistente.nombre;
  const contacto = l.email?.trim() ? `<a href="mailto:${esc(l.email.trim())}">${esc(l.email.trim())}</a>` : pendiente("", "Email de privacidad");
  const canales = ["el formulario o email de los portales inmobiliarios", "email"];
  if (opciones.canales.whatsapp) canales.push("WhatsApp");
  if (opciones.canales.telegram) canales.push("Telegram");
  if (opciones.canales.messenger) canales.push("Messenger de Facebook");
  if (opciones.canales.instagram) canales.push("Instagram");
  const redesMeta = [opciones.canales.whatsapp && "WhatsApp Business", opciones.canales.messenger && "Messenger", opciones.canales.instagram && "Instagram"].filter(Boolean) as string[];

  const subencargados = [
    ["Anthropic, PBC (EE. UU.)", "Modelo de inteligencia artificial que redacta las respuestas del asistente. No usa las conversaciones para entrenar sus modelos. Transferencia internacional amparada en cláusulas contractuales tipo de la Comisión Europea (art. 46 RGPD)."],
    ["Hostinger International Ltd. (Chipre, UE)", "Alojamiento del servidor y de la base de datos."],
    ["Sendinblue SAS – Brevo (Francia, UE)", "Envío de los emails."],
    ...(redesMeta.length ? [["Meta Platforms Ireland Ltd. (Irlanda, UE)", `Mensajería por ${enumerar(redesMeta)}, si nos escribes por ahí.`]] : []),
    ...(opciones.canales.telegram ? [["Telegram Messenger Inc.", "Mensajería por Telegram, si escribes por Telegram. Telegram trata tus datos como responsable según su propia política."]] : []),
  ];

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Política de privacidad · ${esc(ag.nombre)}</title>
<meta name="robots" content="noindex">
<style>
body{font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:760px;margin:0 auto;padding:32px 20px 60px}
h1{font-size:1.6rem;margin:0 0 4px}h2{font-size:1.1rem;margin:28px 0 6px}
.sub{color:#5b6478;margin:0 0 24px}table{border-collapse:collapse;width:100%;font-size:.95rem}
td,th{border:1px solid #dde1e8;padding:8px;text-align:left;vertical-align:top}th{background:#f4f6f9}
.pendiente{background:#fff3cd;padding:0 4px;border-radius:3px}footer{margin-top:40px;color:#5b6478;font-size:.85rem}
</style></head><body>
<h1>Política de privacidad</h1>
<p class="sub">${esc(ag.nombre)} · Atención de consultas sobre inmuebles</p>

<h2>1. Quién es el responsable de tus datos</h2>
<p><b>${pendiente(l.titular, "Titular")}</b>${l.titular?.trim() && l.titular.trim() !== ag.nombre ? ` (${esc(ag.nombre)})` : ""}<br>
NIF/CIF: ${pendiente(l.nif, "NIF")}<br>
Dirección: ${pendiente(l.direccion, "Dirección")}<br>
Contacto para privacidad: ${contacto}</p>

<h2>2. Qué datos tratamos</h2>
<p>Los que nos das al escribirnos por ${canales.join(", ")}: nombre, teléfono, email, el contenido de los mensajes y lo que nos cuentas sobre lo que buscas (tipo de operación, presupuesto, financiación, plazos y preferencias), además de las visitas que agendes. Si escribes por una app de mensajería, también el identificador que esa app nos facilita.</p>

<h2>3. Para qué y con qué base legal</h2>
<table>
<tr><th>Finalidad</th><th>Base legal</th></tr>
<tr><td>Responder a tu consulta, darte información de los inmuebles y organizar visitas.</td><td>Aplicación de medidas precontractuales a petición tuya (art. 6.1.b RGPD).</td></tr>
<tr><td>Enviarte un recordatorio antes de la visita y, si dejas de responder, algún mensaje de seguimiento sobre tu consulta (como máximo los configurados, nunca publicidad general).</td><td>Interés legítimo en atender la consulta que iniciaste (art. 6.1.f RGPD). Puedes oponerte en cualquier momento respondiendo «BAJA».</td></tr>
</table>

<h2>4. Asistente automático</h2>
<p>Las primeras respuestas las da <b>${esc(asistente)}</b>, un asistente automático basado en inteligencia artificial, que siempre se identifica como tal. No toma decisiones con efectos jurídicos sobre ti ni te descarta de forma automática: valora el interés de la consulta para que el equipo de la agencia priorice. En cualquier momento puedes pedir hablar con una persona y la conversación pasa a un comercial.</p>

<h2>5. Cuánto tiempo los guardamos</h2>
<p>Mientras dure tu consulta y, después, ${meses} ${meses === 1 ? "mes" : "meses"} desde tu último mensaje, salvo que tengas una visita pendiente. Pasado ese plazo se borran automáticamente. Si llegas a firmar una operación con la agencia, los datos de esa operación se conservan aparte durante los plazos que marca la ley.</p>

<h2>6. Quién más accede a tus datos</h2>
<p>No cedemos tus datos a terceros salvo obligación legal. Para prestar el servicio, la agencia usa la plataforma de <b>${encargado}</b> como encargado del tratamiento, con contrato conforme al art. 28 RGPD, que a su vez utiliza estos proveedores:</p>
<table><tr><th>Proveedor</th><th>Para qué</th></tr>
${subencargados.map(([p, q]) => `<tr><td>${esc(p)}</td><td>${esc(q)}</td></tr>`).join("\n")}
</table>

<h2>7. Tus derechos</h2>
<p>Puedes pedir acceso, rectificación, supresión, oposición, limitación del tratamiento y portabilidad de tus datos escribiendo a ${contacto}. Para dejar de recibir mensajes basta con responder «BAJA». Si crees que no hemos tratado bien tus datos, puedes reclamar ante la Agencia Española de Protección de Datos (<a href="https://www.aepd.es">www.aepd.es</a>).</p>

<footer>Última actualización: 15 de diciembre de 2026. Plataforma: ${esc(s.nombreComercial)}.</footer>
</body></html>`;
}
