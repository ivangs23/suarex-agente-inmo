// Resumen diario para la agencia: qué ha entrado, qué visitas hay hoy y qué está pendiente.
// Texto fijo, sin modelo: no gasta y no se inventa nada.

import type { Agencia, Comercial, Inmueble, Lead, Visita, Solicitud } from "./tipos.js";
import { fechaLocal, legible, sumarDias } from "./tiempo.js";

const CANAL: Record<string, string> = { whatsapp: "WhatsApp", email: "email", telegram: "Telegram", messenger: "Messenger", instagram: "Instagram" };
const ESTADO: Record<string, string> = {
  nuevo: "nuevo",
  conversando: "conversando",
  cualificado: "cualificado",
  visita_agendada: "visita agendada",
  humano: "lo lleva una persona",
  descartado: "baja",
};

/** Horas que tiene que pasar un cliente sin respuesta para salir como pendiente. */
const HORAS_SIN_RESPUESTA = 2;
/** Días sin ningún contacto para que un piso disponible salga como "sin interés". */
const DIAS_SIN_INTERES = 30;

export interface DatosResumen {
  agencia: Agencia;
  leads: Lead[];
  visitas: Visita[];
  inmuebles: Inmueble[];
  comerciales: Comercial[];
  ahora: Date;
  urlPanel: string;
  /** Quejas y peticiones de privacidad sin resolver. */
  solicitudes?: Solicitud[];
  /** WhatsApp compartido: números desconocidos en «Por revisar» y contactos de la agenda sin clasificar. */
  whatsapp?: { porRevisar: number; sinClasificar: number };
}

const hora = (d: Date, zona: string) =>
  new Intl.DateTimeFormat("es-ES", { timeZone: zona, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

function quien(l: Lead | undefined) {
  if (!l) return "un contacto";
  return l.nombre || l.telefono || l.email || "un contacto";
}

export function construirResumen(d: DatosResumen): { asunto: string; texto: string; hayNovedades: boolean } {
  const zona = d.agencia.config.horarioVisitas.zonaHoraria;
  const hoy = fechaLocal(d.ahora, zona);
  const ahoraMs = d.ahora.getTime();
  const desde = ahoraMs - 24 * 3_600_000;
  const porId = new Map(d.leads.map((l) => [l.id, l]));
  const comercial = (id?: string | null) => d.comerciales.find((c) => c.id === id)?.nombre;
  const titulo = (ref?: string | null) => (ref ? d.inmuebles.find((i) => i.ref === ref)?.titulo ?? ref : "");

  const nuevos = d.leads.filter((l) => new Date(l.creadoEn).getTime() >= desde);
  const agendadas = d.visitas.filter((v) => v.estado === "agendada");
  const deHoy = agendadas
    .filter((v) => fechaLocal(new Date(v.inicio), zona) === hoy)
    .sort((a, b) => a.inicio.localeCompare(b.inicio));
  const limiteSemana = sumarDias(hoy, 7);
  const proximas = agendadas.filter((v) => {
    const dia = fechaLocal(new Date(v.inicio), zona);
    return dia > hoy && dia <= limiteSemana;
  });
  const teNecesitan = d.leads.filter((l) => l.estado === "humano");
  const sinRespuesta = d.leads.filter((l) => {
    if (l.estado === "humano" || l.estado === "descartado" || !l.ultimoMensajeLeadEn) return false;
    const cliente = new Date(l.ultimoMensajeLeadEn).getTime();
    const agente = l.ultimoMensajeAgenteEn ? new Date(l.ultimoMensajeAgenteEn).getTime() : 0;
    return cliente > agente && ahoraMs - cliente > HORAS_SIN_RESPUESTA * 3_600_000;
  });

  // Interés por piso en los últimos 7 días y pisos disponibles sin ningún contacto en 30
  const hace7 = ahoraMs - 7 * 86_400_000;
  const hace30 = ahoraMs - DIAS_SIN_INTERES * 86_400_000;
  const interes = new Map<string, number>();
  for (const l of d.leads) {
    if (l.inmuebleRef && new Date(l.creadoEn).getTime() >= hace7) interes.set(l.inmuebleRef, (interes.get(l.inmuebleRef) ?? 0) + 1);
  }
  const masInteres = [...interes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const conContactoReciente = new Set(d.leads.filter((l) => l.inmuebleRef && new Date(l.creadoEn).getTime() >= hace30).map((l) => l.inmuebleRef));
  const sinInteres = d.inmuebles.filter((i) => i.estado === "disponible" && !conContactoReciente.has(i.ref));

  const L: string[] = [];
  L.push(`Buenos días. Este es el resumen de ${d.agencia.nombre} (${legible(d.ahora, zona).replace(/,? \d\d:\d\d$/, "")}).`, "");

  L.push(`CONTACTOS NUEVOS (últimas 24 h): ${nuevos.length}`);
  for (const l of nuevos.slice(0, 15)) {
    const piso = l.inmuebleRef ? ` · ${l.inmuebleRef}` : "";
    L.push(`- ${quien(l)} (${CANAL[l.canal] ?? l.canal}${piso}) · ${ESTADO[l.estado] ?? l.estado}`);
  }
  if (nuevos.length > 15) L.push(`- y ${nuevos.length - 15} más`);
  L.push("");

  L.push(`VISITAS DE HOY: ${deHoy.length}`);
  for (const v of deHoy) {
    const c = comercial(v.comercialId);
    L.push(`- ${hora(new Date(v.inicio), zona)} · ${titulo(v.ref)} (${v.ref}) · ${quien(porId.get(v.leadId))}${c ? ` · con ${c}` : ""}`);
  }
  L.push(`Próximos 7 días: ${proximas.length} visita${proximas.length === 1 ? "" : "s"} más.`, "");

  const pendientes = (d.solicitudes ?? []).filter((s) => s.estado === "abierta");
  if (pendientes.length) {
    L.push(`QUEJAS Y PRIVACIDAD SIN RESOLVER: ${pendientes.length}`);
    for (const s of pendientes.slice(0, 10)) {
      const dias = s.plazo ? Math.round((Date.parse(s.plazo) - Date.parse(hoy)) / 86_400_000) : null;
      const plazo = dias === null ? "" : dias < 0 ? ` · ¡PLAZO VENCIDO hace ${-dias} día${dias === -1 ? "" : "s"}!` : ` · quedan ${dias} día${dias === 1 ? "" : "s"} de plazo`;
      L.push(`- ${s.tipo === "queja" ? `Queja (${s.categoria})` : `Privacidad (${s.categoria})`} · ${s.cliente ?? "un contacto"}${plazo}`);
    }
    L.push("");
  }

  const wa = d.whatsapp;
  if (wa && (wa.porRevisar || wa.sinClasificar)) {
    L.push("WHATSAPP COMPARTIDO (Canales → Contactos personales)");
    if (wa.porRevisar) L.push(`- ${wa.porRevisar} número${wa.porRevisar === 1 ? "" : "s"} por revisar: el asistente no les contesta hasta que digas si son clientes o personales`);
    if (wa.sinClasificar) L.push(`- ${wa.sinClasificar} contacto${wa.sinClasificar === 1 ? "" : "s"} de tu agenda sin clasificar`);
    L.push("");
  }

  L.push(`TE NECESITAN: ${teNecesitan.length}`);
  for (const l of teNecesitan.slice(0, 10)) L.push(`- ${quien(l)}${l.inmuebleRef ? ` · ${l.inmuebleRef}` : ""}`);
  if (sinRespuesta.length) {
    L.push(`Clientes que escribieron hace más de ${HORAS_SIN_RESPUESTA} h y siguen sin respuesta: ${sinRespuesta.length}`);
    for (const l of sinRespuesta.slice(0, 10)) L.push(`- ${quien(l)}`);
  }
  L.push("");

  if (masInteres.length) {
    L.push("PISOS CON MÁS INTERÉS (7 días)");
    for (const [ref, n] of masInteres) L.push(`- ${ref} · ${titulo(ref)}: ${n} contacto${n === 1 ? "" : "s"}`);
    L.push("");
  }
  if (sinInteres.length) {
    L.push(`PISOS DISPONIBLES SIN NINGÚN CONTACTO EN ${DIAS_SIN_INTERES} DÍAS: ${sinInteres.length}`);
    L.push(sinInteres.slice(0, 10).map((i) => i.ref).join(", ") + (sinInteres.length > 10 ? "…" : ""));
    L.push("Quizá convenga revisar el precio o las fotos en los portales.", "");
  }

  L.push(`Abrir el panel: ${d.urlPanel}`);

  const hayNovedades = nuevos.length > 0 || deHoy.length > 0 || teNecesitan.length > 0 || sinRespuesta.length > 0 || pendientes.length > 0 || Boolean(wa?.porRevisar);
  const partes = [
    `${nuevos.length} nuevo${nuevos.length === 1 ? "" : "s"}`,
    `${deHoy.length} visita${deHoy.length === 1 ? "" : "s"} hoy`,
    teNecesitan.length ? `${teNecesitan.length} te necesita${teNecesitan.length === 1 ? "" : "n"}` : "",
    pendientes.length ? `${pendientes.length} queja${pendientes.length === 1 ? "" : "s"} o petición${pendientes.length === 1 ? "" : "es"} pendiente${pendientes.length === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return { asunto: `Resumen del día: ${partes.join(", ")}`, texto: L.join("\n"), hayNovedades };
}
