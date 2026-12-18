import { sinFormula } from "./csv.js";
// Informe mensual por comercial: contactos asignados, visitas y operaciones como captador y como
// vendedor. Es la base para liquidar comisiones, así que solo cuenta lo que está registrado.

import { z } from "zod";
import type { Agencia, Comercial, Lead, Operacion, Visita } from "./tipos.js";
import type { Repo } from "./repo.js";
import { localAUtc } from "./tiempo.js";

export const esquemaOperacion = z.object({
  ref: z.string().min(1).max(30),
  tipo: z.enum(["venta", "alquiler"]).optional(),
  leadId: z.string().uuid().nullable().optional(),
  captadorId: z.string().uuid().nullable().optional(),
  vendedorId: z.string().uuid().nullable().optional(),
  precio: z.number().min(0).max(1e9).nullable().optional(),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notas: z.string().max(1000).nullable().optional(),
  /** Marca el piso como vendido o alquilado (por defecto sí). */
  marcarInmueble: z.boolean().optional(),
});

export interface FilaInforme {
  comercialId: string;
  nombre: string;
  activo: boolean;
  contactos: number;
  visitas: number;
  visitasHechas: number;
  captadas: number;
  importeCaptado: number;
  vendidas: number;
  importeVendido: number;
}

/** Primer y último día del mes (AAAA-MM) y sus límites en UTC según la zona de la agencia. */
export function limitesMes(mes: string, zona: string) {
  const [y, m] = mes.split("-").map(Number);
  const primero = `${mes}-01`;
  const siguiente = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const ultimo = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { primero, ultimo, desde: localAUtc(primero, "00:00", zona), hasta: localAUtc(siguiente, "00:00", zona) };
}

export async function informeMensual(d: { agencia: Agencia; repo: Repo; comerciales: Comercial[]; mes: string; ahora: Date }) {
  const zona = d.agencia.config.horarioVisitas.zonaHoraria;
  const { primero, ultimo, desde, hasta } = limitesMes(d.mes, zona);
  const [contactos, visitas, operaciones, leads] = await Promise.all([
    d.repo.asignadosEntre(desde, hasta),
    d.repo.visitas(),
    d.repo.operaciones(primero, ultimo),
    d.repo.leads(1000),
  ]);
  const delMes = visitas.filter((v: Visita) => v.estado === "agendada" && new Date(v.inicio) >= desde && new Date(v.inicio) < hasta);
  const filas: FilaInforme[] = d.comerciales.map((c) => {
    const capt = operaciones.filter((o) => o.captadorId === c.id);
    const vend = operaciones.filter((o) => o.vendedorId === c.id);
    const mias = delMes.filter((v) => v.comercialId === c.id);
    return {
      comercialId: c.id,
      nombre: c.nombre,
      activo: c.activo,
      contactos: contactos.get(c.id) ?? 0,
      visitas: mias.length,
      visitasHechas: mias.filter((v) => new Date(v.fin) <= d.ahora && v.resultado !== "no_vino").length,
      captadas: capt.length,
      importeCaptado: capt.reduce((s, o) => s + (o.precio ?? 0), 0),
      vendidas: vend.length,
      importeVendido: vend.reduce((s, o) => s + (o.precio ?? 0), 0),
    };
  });
  const nombre = (id: string | null) => d.comerciales.find((c) => c.id === id)?.nombre ?? null;
  const cliente = (id: string | null) => {
    const l = leads.find((x: Lead) => x.id === id);
    return l ? l.nombre || l.telefono || l.email || null : null;
  };
  return {
    mes: d.mes,
    filas,
    operaciones: operaciones.map((o: Operacion) => ({ ...o, captador: nombre(o.captadorId), vendedor: nombre(o.vendedorId), cliente: cliente(o.leadId) })),
  };
}

export function informeACsv(inf: Awaited<ReturnType<typeof informeMensual>>): string {
  const cab = ["comercial", "contactos", "visitas", "visitas_hechas", "captadas", "importe_captado", "vendidas", "importe_vendido"];
  const esc = (v: unknown) => {
    const s = sinFormula(String(v ?? ""));
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lineas = inf.filas.map((f) => [f.nombre, f.contactos, f.visitas, f.visitasHechas, f.captadas, f.importeCaptado, f.vendidas, f.importeVendido].map(esc).join(";"));
  const ops = inf.operaciones.map((o) => [o.fecha, o.ref, o.tipo, o.precio ?? "", o.captador ?? "", o.vendedor ?? "", o.cliente ?? "", o.notas ?? ""].map(esc).join(";"));
  return [cab.join(";"), ...lineas, "", "fecha;ref;tipo;precio;captador;vendedor;cliente;notas", ...ops].join("\n") + "\n";
}
