import type { AgenciaConfig } from "./config.js";
import { diaSemana, fechaLocal, localAUtc, sumarDias, legible } from "./tiempo.js";

export interface Hueco {
  inicio: string; // ISO UTC
  fin: string;
  texto: string;
}

export interface Ocupado {
  comercialId: string;
  inicio: string;
  fin: string;
}

/**
 * Calcula huecos libres de visita para un comercial en los próximos días,
 * respetando horario, antelación mínima y visitas ya agendadas.
 */
export function huecosLibres(
  agencia: AgenciaConfig,
  comercialId: string,
  ocupados: Ocupado[],
  ahora: Date,
  opciones: { desdeFecha?: string; maximo?: number } = {},
): Hueco[] {
  const h = agencia.horarioVisitas;
  const zona = h.zonaHoraria;
  const dur = h.duracionMinutos * 60_000;
  const minimo = ahora.getTime() + h.antelacionMinimaHoras * 3_600_000;
  const hoy = fechaLocal(ahora, zona);
  const inicioBusqueda = opciones.desdeFecha && opciones.desdeFecha > hoy ? opciones.desdeFecha : hoy;
  const maximo = opciones.maximo ?? 6;
  const mios = ocupados.filter((o) => o.comercialId === comercialId);
  const res: Hueco[] = [];

  for (let i = 0; i < h.diasVista && res.length < maximo; i++) {
    const dia = sumarDias(inicioBusqueda, i);
    const tramos = h.dias[diaSemana(dia)] ?? [];
    for (const tramo of tramos) {
      const [desde, hasta] = tramo.split("-");
      const finTramo = localAUtc(dia, hasta, zona).getTime();
      for (let t = localAUtc(dia, desde, zona).getTime(); t + dur <= finTramo; t += dur) {
        if (t < minimo) continue;
        const choca = mios.some((o) => t < Date.parse(o.fin) && t + dur > Date.parse(o.inicio));
        if (choca) continue;
        res.push({
          inicio: new Date(t).toISOString(),
          fin: new Date(t + dur).toISOString(),
          texto: legible(new Date(t), zona),
        });
        if (res.length >= maximo) break;
      }
      if (res.length >= maximo) break;
    }
  }
  return repartir(res, maximo);
}

/** Evita ofrecer seis horas seguidas del mismo día: intercala días distintos. */
function repartir(huecos: Hueco[], maximo: number): Hueco[] {
  const porDia = new Map<string, Hueco[]>();
  for (const x of huecos) {
    const k = x.inicio.slice(0, 10);
    porDia.set(k, [...(porDia.get(k) ?? []), x]);
  }
  const res: Hueco[] = [];
  while (res.length < Math.min(maximo, huecos.length)) {
    for (const lista of porDia.values()) {
      const x = lista.shift();
      if (x) res.push(x);
    }
  }
  return res.sort((a, b) => a.inicio.localeCompare(b.inicio));
}

export function huecoValido(
  agencia: AgenciaConfig,
  comercialId: string,
  ocupados: Ocupado[],
  ahora: Date,
  inicioIso: string,
): Hueco | null {
  const objetivo = Date.parse(inicioIso);
  if (Number.isNaN(objetivo)) return null;
  const zona = agencia.horarioVisitas.zonaHoraria;
  const dia = fechaLocal(new Date(objetivo), zona);
  const candidatos = huecosLibres(agencia, comercialId, ocupados, ahora, { desdeFecha: dia, maximo: 200 });
  return candidatos.find((c) => Date.parse(c.inicio) === objetivo) ?? null;
}
