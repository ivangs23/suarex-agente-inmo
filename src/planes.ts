/**
 * Planes de SuarEx: la única fuente de verdad en la app sobre qué incluye cada plan.
 * Ningún otro archivo compara nombres de plan: todos preguntan `tiene(agencia, "...")`.
 *
 * Los precios no están aquí: viven en la web (suarex-vercel, lib/pricing.ts). La app no cobra,
 * solo guarda el plan y el plazo de cada agencia y activa o limita funciones.
 */
import type { PlanId, PlazoId } from "./tipos.js";

export type Funcion =
  | "ia_autonoma" // el asistente contesta solo (sin ella, solo deja un borrador)
  | "cualificacion" // cualificación y temperatura automáticas
  | "agenda_ia" // el asistente agenda visitas en huecos reales
  | "seguimiento_auto" // seguimientos automáticos tras silencio
  | "oportunidades" // cruce de cartera con demanda («¿A quién le encaja?»)
  | "captacion" // etiqueta y aviso específico de captación de propietarios
  | "acciones_bloque" // acciones en bloque y exportar contactos desde el tablero
  | "webhook"; // webhook de eventos (CRM, Zapier, Make, n8n)

export const FUNCIONES: readonly Funcion[] = [
  "ia_autonoma",
  "cualificacion",
  "agenda_ia",
  "seguimiento_auto",
  "oportunidades",
  "captacion",
  "acciones_bloque",
  "webhook",
];

export const NOMBRE_FUNCION: Record<Funcion, string> = {
  ia_autonoma: "El asistente contesta solo",
  cualificacion: "Cualificación y temperatura automáticas",
  agenda_ia: "El asistente agenda visitas",
  seguimiento_auto: "Seguimiento automático",
  oportunidades: "Oportunidades: cartera y demanda",
  captacion: "Aviso de captación de propietarios",
  acciones_bloque: "Acciones en bloque y exportar contactos",
  webhook: "Webhook de eventos (Zapier, Make, n8n)",
};

export interface Plan {
  id: PlanId;
  nombre: string;
  /** Personas con acceso al panel (administradores y comerciales). */
  maxUsuarios: number;
  funciones: readonly Funcion[];
}

const ASISTENTE: readonly Funcion[] = ["ia_autonoma", "cualificacion", "agenda_ia", "seguimiento_auto"];

export const PLANES: Record<PlanId, Plan> = {
  esencial: { id: "esencial", nombre: "Esencial", maxUsuarios: 3, funciones: [] },
  asistente: { id: "asistente", nombre: "Asistente", maxUsuarios: 5, funciones: ASISTENTE },
  agencia: { id: "agencia", nombre: "Agencia", maxUsuarios: 10, funciones: FUNCIONES },
};

/** De menor a mayor: sirve para saber si un cambio es subida o bajada. */
export const ORDEN_PLANES: readonly PlanId[] = ["esencial", "asistente", "agencia"];

export const PLAZOS: Record<PlazoId, string> = { mensual: "Mensual", anual: "Anual", bianual: "2 años" };

export const esPlan = (x: unknown): x is PlanId => typeof x === "string" && x in PLANES;
export const esPlazo = (x: unknown): x is PlazoId => typeof x === "string" && x in PLAZOS;

/** El plan de la agencia; si viniera algo raro, el más completo, para no quitar funciones por error. */
export function planDe(agencia: { plan?: string | null }): Plan {
  return esPlan(agencia.plan) ? PLANES[agencia.plan] : PLANES.agencia;
}

export function tiene(agencia: { plan?: string | null }, f: Funcion): boolean {
  return planDe(agencia).funciones.includes(f);
}

/** El plan más barato que incluye la función, para el texto «Disponible en Asistente». */
export function planMinimo(f: Funcion): PlanId {
  return ORDEN_PLANES.find((p) => PLANES[p].funciones.includes(f))!;
}

/** True si pasar de `de` a `a` es bajar de plan. */
export const esBajada = (de: PlanId, a: PlanId) => ORDEN_PLANES.indexOf(a) < ORDEN_PLANES.indexOf(de);

/** Lo que el panel necesita para pintar la tarjeta «Tu plan» y los candados. */
export function resumenPlan(agencia: { plan?: string | null; plazo?: string | null; planDesde?: string; planHasta?: string | null }, usuarios: number) {
  const p = planDe(agencia);
  return {
    id: p.id,
    nombre: p.nombre,
    plazo: esPlazo(agencia.plazo) ? agencia.plazo : "mensual",
    plazoNombre: PLAZOS[esPlazo(agencia.plazo) ? agencia.plazo : "mensual"],
    desde: agencia.planDesde ?? null,
    hasta: agencia.planHasta ?? null,
    usuarios,
    maxUsuarios: p.maxUsuarios,
    funciones: Object.fromEntries(
      FUNCIONES.map((f) => [f, { nombre: NOMBRE_FUNCION[f], incluida: p.funciones.includes(f), planNecesario: planMinimo(f), planNecesarioNombre: PLANES[planMinimo(f)].nombre }]),
    ) as Record<Funcion, { nombre: string; incluida: boolean; planNecesario: PlanId; planNecesarioNombre: string }>,
  };
}
