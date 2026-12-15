// A qué comercial va cada cliente. Los comerciales van a comisión, así que el criterio tiene que
// ser predecible y justo:
//  1. Si la agencia quiere que el cliente se quede con quien lo atendió primero, se respeta.
//  2. Si no, o si aún no tiene comercial, el del piso (su captador).
//  3. Sin piso, o si ese comercial no está activo: por turnos (al que menos contactos lleva en los
//     últimos 30 días) o, si la agencia lo elige, entre los de la zona.

import type { Agencia, Comercial, Inmueble, Lead } from "./tipos.js";
import type { Repo } from "./repo.js";

const DIAS_TURNOS = 30;

export const asignacionDe = (a: Agencia) => a.config.asignacion ?? { cliente: "primero" as const, reparto: "turnos" as const };

const normal = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export interface ContextoReparto {
  agencia: Agencia;
  comerciales: Comercial[];
  repo: Repo;
  ahora: () => Date;
}

/** Comercial que debe atender a este cliente (para este piso, si lo hay). No guarda nada. */
export async function comercialPara(ctx: ContextoReparto, lead: Pick<Lead, "comercialId" | "cualificacion"> | null, inmueble?: Inmueble): Promise<Comercial> {
  const activos = ctx.comerciales.filter((c) => c.activo);
  if (!activos.length) throw new Error("La agencia no tiene comerciales activos: pasa la conversación a una persona.");
  const conf = asignacionDe(ctx.agencia);
  const delCliente = activos.find((c) => c.id === lead?.comercialId);
  if (conf.cliente === "primero" && delCliente) return delCliente;
  const captador = inmueble ? activos.find((c) => c.id === inmueble.comercial) : undefined;
  if (captador) return captador;
  if (delCliente) return delCliente;
  return porReparto(ctx, activos, lead, inmueble);
}

async function porReparto(ctx: ContextoReparto, activos: Comercial[], lead: Pick<Lead, "cualificacion"> | null, inmueble?: Inmueble) {
  let candidatos = activos;
  if (asignacionDe(ctx.agencia).reparto === "zona") {
    const texto = normal([inmueble?.barrio, lead?.cualificacion?.preferencias, lead?.cualificacion?.zona].filter(Boolean).join(" "));
    const deLaZona = activos.filter((c) => c.zonas.some((z) => z.trim() && texto.includes(normal(z.trim()))));
    if (deLaZona.length) candidatos = deLaZona;
  }
  if (candidatos.length === 1) return candidatos[0];
  const desde = new Date(ctx.ahora().getTime() - DIAS_TURNOS * 86_400_000);
  const cuenta = await ctx.repo.asignaciones(desde);
  // Al que menos lleva; si empatan, al que hace más que no recibe uno; si no, el orden de la lista
  return [...candidatos].sort((a, b) => {
    const ca = cuenta.get(a.id);
    const cb = cuenta.get(b.id);
    const dn = (ca?.n ?? 0) - (cb?.n ?? 0);
    if (dn) return dn;
    return (ca?.ultima ?? "").localeCompare(cb?.ultima ?? "");
  })[0];
}
