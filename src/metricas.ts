// Métricas para la agencia: lo que SuarEx ha hecho por ella en un mes (contactos atendidos, a qué
// hora, en cuánto tiempo, visitas y operaciones). Solo cuenta lo registrado; lo único estimado son
// las horas ahorradas, y el panel dice cómo se calculan.

import type { Agencia, AgenciaConfig, Visita } from "./tipos.js";
import type { Repo } from "./repo.js";
import { limitesMes } from "./informe.js";
import { diaSemana, fechaLocal, horaLocal, sumarMeses } from "./tiempo.js";
import { tiene } from "./planes.js";

/** Minutos que se calcula que le cuesta a una persona escribir cada respuesta del asistente. */
export const MINUTOS_POR_RESPUESTA = 2;
/** Una respuesta «al momento» llega antes de estos minutos. */
export const MINUTOS_RAPIDA = 5;
/** Meses que enseña la evolución (incluido el elegido). */
const MESES_EVOLUCION = 6;

/** True si el instante cae fuera del horario de la agencia (el de visitas de Configuración). */
export function fueraDeHorario(fecha: Date, horario: AgenciaConfig["horarioVisitas"]): boolean {
  const zona = horario.zonaHoraria;
  const franjas = horario.dias[diaSemana(fechaLocal(fecha, zona))] ?? [];
  const h = horaLocal(fecha, zona);
  return !franjas.some((f) => {
    const [ini, fin] = f.split("-");
    return h >= ini && h < fin;
  });
}

function mediana(xs: number[]): number | null {
  if (!xs.length) return null;
  const o = [...xs].sort((a, b) => a - b);
  const m = Math.floor(o.length / 2);
  return Math.round(o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2);
}

const CUALIFICADO = new Set(["cualificado", "visita_agendada"]);

/**
 * Cifras de un mes. Con `msTranscurridos`, solo cuenta ese tiempo desde el día 1: así un mes en
 * curso se compara con el mismo tramo del anterior y no con el mes entero.
 */
async function delPeriodo(d: { agencia: Agencia; repo: Repo; mes: string; ahora: Date; visitas: Visita[]; msTranscurridos?: number }) {
  const horario = d.agencia.config.horarioVisitas;
  const lim = limitesMes(d.mes, horario.zonaHoraria);
  const desde = lim.desde;
  const hasta = d.msTranscurridos !== undefined ? new Date(Math.min(lim.hasta.getTime(), desde.getTime() + d.msTranscurridos)) : lim.hasta;
  const primero = lim.primero;
  const ultimo = d.msTranscurridos !== undefined ? fechaLocal(new Date(hasta.getTime() - 1), horario.zonaHoraria) : lim.ultimo;
  const [contactos, salientes, operaciones] = await Promise.all([
    d.repo.contactosParaMetricas(desde, hasta),
    d.repo.mensajesSalientes(desde, hasta),
    d.repo.operaciones(primero, ultimo),
  ]);

  const segundos = (c: (typeof contactos)[number]) => (c.primerMensaje && c.respuestaEn ? (Date.parse(c.respuestaEn) - Date.parse(c.primerMensaje)) / 1000 : null);
  const tiempos = contactos.map(segundos).filter((x): x is number => x !== null);
  const rapida = (c: (typeof contactos)[number]) => {
    const s = segundos(c);
    return s !== null && s <= MINUTOS_RAPIDA * 60;
  };
  const fuera = contactos.filter((c) => fueraDeHorario(new Date(c.primerMensaje ?? c.creadoEn), horario));
  const conRespuesta = contactos.filter((c) => c.respuestaEn);

  const enRango = (iso: string) => {
    const t = Date.parse(iso);
    return t >= desde.getTime() && t < hasta.getTime();
  };
  const agendadas = d.visitas.filter((v) => v.estado === "agendada" && enRango(v.creadaEn));
  const hechas = d.visitas.filter((v) => v.estado === "agendada" && enRango(v.inicio) && Date.parse(v.fin) <= d.ahora.getTime() && v.resultado !== "no_vino");

  const asistente = salientes.filter((m) => m.de === "agente");
  const porCanal: Record<string, number> = {};
  for (const c of contactos) {
    const k = c.origen.startsWith("portal") ? "portal" : c.canal;
    porCanal[k] = (porCanal[k] ?? 0) + 1;
  }

  return {
    contactos: {
      total: contactos.length,
      fueraHorario: fuera.length,
      fueraHorarioRapida: fuera.filter(rapida).length,
      porCanal,
      cualificados: contactos.filter((c) => c.temperatura || c.conCualificacion || CUALIFICADO.has(c.estado)).length,
    },
    respuesta: {
      medianaSegundos: mediana(tiempos),
      medidas: tiempos.length,
      rapidas: contactos.filter(rapida).length,
      /** Quién contestó primero: el asistente o una persona del equipo. */
      porAsistente: conRespuesta.filter((c) => c.respuestaDe === "agente").length,
      porEquipo: conRespuesta.filter((c) => c.respuestaDe === "comercial").length,
    },
    mensajes: {
      asistente: asistente.length,
      asistenteFueraHorario: asistente.filter((m) => fueraDeHorario(new Date(m.en), horario)).length,
      equipo: salientes.length - asistente.length,
    },
    horasAhorradas: Math.round((asistente.length * MINUTOS_POR_RESPUESTA) / 6) / 10,
    visitas: { agendadas: agendadas.length, hechas: hechas.length },
    operaciones: {
      total: operaciones.length,
      importe: operaciones.reduce((s, o) => s + (o.precio ?? 0), 0),
      conContacto: operaciones.filter((o) => o.leadId).length,
    },
  };
}

export async function metricasMes(d: { agencia: Agencia; repo: Repo; mes: string; ahora: Date }) {
  const zona = d.agencia.config.horarioVisitas.zonaHoraria;
  const anteriorMes = sumarMeses(`${d.mes}-01`, -1).slice(0, 7);
  const inicioEvolucion = sumarMeses(`${d.mes}-01`, -(MESES_EVOLUCION - 1)).slice(0, 7);
  const visitas = await d.repo.visitas();
  const hoy = fechaLocal(d.ahora, zona);
  const enCurso = hoy.startsWith(d.mes);
  // Mes en curso: se compara con los mismos días del mes anterior
  const msTranscurridos = enCurso ? d.ahora.getTime() - limitesMes(d.mes, zona).desde.getTime() : undefined;
  const [actual, anterior, porMes, operaciones] = await Promise.all([
    delPeriodo({ ...d, visitas }),
    delPeriodo({ ...d, mes: anteriorMes, visitas, msTranscurridos }),
    d.repo.contactosPorMes(limitesMes(inicioEvolucion, zona).desde, zona),
    d.repo.operaciones(`${inicioEvolucion}-01`, limitesMes(d.mes, zona).ultimo),
  ]);

  const evolucion = Array.from({ length: MESES_EVOLUCION }, (_, i) => {
    const mes = sumarMeses(`${inicioEvolucion}-01`, i).slice(0, 7);
    return {
      mes,
      contactos: porMes.get(mes) ?? 0,
      visitas: visitas.filter((v) => v.estado === "agendada" && fechaLocal(new Date(v.creadaEn), zona).startsWith(mes)).length,
      operaciones: operaciones.filter((o) => o.fecha.startsWith(mes)).length,
    };
  });

  return {
    mes: d.mes,
    enCurso,
    /** El asistente contesta solo (sin esto, el equipo envía las respuestas sugeridas). */
    iaAutonoma: tiene(d.agencia, "ia_autonoma"),
    minutosPorRespuesta: MINUTOS_POR_RESPUESTA,
    minutosRapida: MINUTOS_RAPIDA,
    ...actual,
    anterior: {
      mes: anteriorMes,
      /** Mes en curso: el anterior solo hasta el mismo día y hora. */
      mismosDias: enCurso,
      contactos: anterior.contactos.total,
      fueraHorario: anterior.contactos.fueraHorario,
      medianaSegundos: anterior.respuesta.medianaSegundos,
      visitas: anterior.visitas.agendadas,
      operaciones: anterior.operaciones.total,
      horasAhorradas: anterior.horasAhorradas,
    },
    evolucion,
  };
}

export type Metricas = Awaited<ReturnType<typeof metricasMes>>;
