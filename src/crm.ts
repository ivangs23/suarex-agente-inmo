// Vista CRM: puntúa cada contacto y dice en qué etapa está y qué toca hacer.
// Todo se calcula a partir de lo que ya guarda el asistente (estado, temperatura,
// cualificación, mensajes y visitas): nadie tiene que rellenar nada a mano.

import type { Lead, Visita } from "./tipos.js";

export type Etapa = "nuevo" | "conversando" | "cualificado" | "visita" | "persona" | "descartado";
export type Nivel = "listo" | "interesado" | "seguimiento" | "porConocer" | "frio" | "descartado";

export interface FichaCrm {
  /** Intención de compra o alquiler, de 0 a 100. */
  puntos: number;
  nivel: Nivel;
  etapa: Etapa;
  /** Qué toca hacer ahora con este contacto, en una frase. */
  siguientePaso: string;
  /** Lo lleva una persona, el cliente escribió lo último y nadie le ha contestado todavía. */
  esperandoDesde: string | null;
  /** Datos de la ficha que ya tiene y los que faltan. */
  datos: { tiene: number; total: number; faltan: string[] };
  /** Última actividad (mensaje de cualquiera) o, si no hay, cuándo entró. */
  ultimaActividad: string;
  proximaVisita: string | null;
}

const BASE: Record<Lead["estado"], number> = {
  nuevo: 10,
  conversando: 25,
  cualificado: 55,
  visita_agendada: 80,
  humano: 45,
  descartado: 0,
};

const ETAPA: Record<Lead["estado"], Etapa> = {
  nuevo: "nuevo",
  conversando: "conversando",
  cualificado: "cualificado",
  visita_agendada: "visita",
  humano: "persona",
  descartado: "descartado",
};

const DIA = 86_400_000;

function fechaCorta(iso: string, zona: string) {
  return new Date(iso).toLocaleString("es-ES", { timeZone: zona, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function hace(ms: number) {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(min, 1)} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} días`;
}

export function fichaCrm(
  lead: Lead,
  visitas: Visita[],
  preguntas: { id: string; pregunta: string }[],
  ahora = new Date(),
  zona = "Europe/Madrid",
  /** Plan sin respuesta automática: siempre contesta una persona. */
  manual = false,
): FichaCrm {
  const t = ahora.getTime();
  const propias = visitas.filter((v) => v.leadId === lead.id && v.estado !== "cancelada");
  const proxima = propias.filter((v) => Date.parse(v.fin) > t).sort((a, b) => a.inicio.localeCompare(b.inicio))[0] ?? null;
  // Pasada y no marcada como «no vino» cuenta como hecha; si el comercial marcó que no vino, no.
  const pasadas = propias.filter((v) => Date.parse(v.fin) <= t);
  const hecha = pasadas.some((v) => v.resultado !== "no_vino");
  const noVino = !hecha && pasadas.some((v) => v.resultado === "no_vino");

  const ult = lead.mensajes.at(-1);
  const ultimaActividad = ult?.en ?? lead.creadoEn;
  // Solo cuenta si la conversación la lleva una persona: si no, contesta el asistente.
  const esperandoDesde = ult?.de === "lead" && lead.estado === "humano" ? ult.en : null;

  // Datos de la ficha: contacto, piso y las preguntas de cualificación de la agencia.
  const campos: [string, boolean][] = [
    ["nombre", Boolean(lead.nombre)],
    ["teléfono o email", Boolean(lead.telefono || lead.email || lead.telegramChatId || lead.messengerId || lead.instagramId)],
    ["piso de interés", Boolean(lead.inmuebleRef)],
    ...preguntas.map((p): [string, boolean] => [p.id, Boolean(lead.cualificacion?.[p.id]?.trim())]),
  ];
  const faltan = campos.filter(([, ok]) => !ok).map(([n]) => n);
  const datos = { tiene: campos.length - faltan.length, total: campos.length, faltan };

  const quieto = t - Date.parse(ultimaActividad);
  let puntos = BASE[lead.estado];
  if (lead.estado !== "descartado") {
    if (lead.temperatura === "caliente") puntos += 25;
    else if (lead.temperatura === "templado") puntos += 10;
    else if (lead.temperatura === "frio") puntos -= 10;
    const respondidas = preguntas.filter((p) => lead.cualificacion?.[p.id]?.trim()).length;
    if (preguntas.length) puntos += Math.round((15 * respondidas) / preguntas.length);
    if (proxima) puntos = Math.max(puntos, 85);
    if (hecha) puntos = Math.max(puntos, 90);
    if (!proxima && quieto > 14 * DIA) puntos -= 25;
    else if (!proxima && quieto > 7 * DIA) puntos -= 15;
  }
  puntos = Math.max(0, Math.min(100, puntos));

  // Con poca nota: frío si lo ha dicho el asistente o lleva una semana parado; si no, aún no le conocemos.
  const nivel: Nivel =
    lead.estado === "descartado" ? "descartado"
    : puntos >= 80 ? "listo"
    : puntos >= 55 ? "interesado"
    : puntos >= 30 ? "seguimiento"
    : lead.temperatura === "frio" || quieto > 7 * DIA ? "frio"
    : "porConocer";

  let siguientePaso: string;
  if (lead.estado === "descartado") siguientePaso = "Nada: está dado de baja.";
  else if (lead.estado === "humano")
    siguientePaso = esperandoDesde
      ? `Contestarle tú: lleva ${hace(t - Date.parse(esperandoDesde))} esperando.`
      : "Lo lleva una persona del equipo. Devuélvelo al asistente cuando acabes.";
  else if (proxima) siguientePaso = `Visita el ${fechaCorta(proxima.inicio, zona)}. Prepárala.`;
  else if (hecha) siguientePaso = "Ya visitó el piso: llámale para cerrar.";
  else if (noVino) siguientePaso = "No vino a la visita: llámale para buscar otro día.";
  else if (lead.estado === "cualificado") siguientePaso = "Está cualificado: proponle una visita.";
  else if (manual)
    siguientePaso = lead.borrador
      ? "Revisa la respuesta sugerida y envíala."
      : ult?.de === "lead" ? "Contestarle tú." : "Escríbele cuando toque el siguiente paso.";
  else if (!esperandoDesde && lead.seguimientosEnviados > 0)
    siguientePaso = `No contesta. El asistente le ha escrito ${lead.seguimientosEnviados} ${lead.seguimientosEnviados === 1 ? "vez" : "veces"} más.`;
  else if (lead.estado === "conversando") siguientePaso = "El asistente le está haciendo las preguntas.";
  else siguientePaso = "El asistente le contesta ahora.";

  return {
    puntos,
    nivel,
    etapa: ETAPA[lead.estado],
    siguientePaso,
    esperandoDesde,
    datos,
    ultimaActividad,
    proximaVisita: proxima?.inicio ?? null,
  };
}
