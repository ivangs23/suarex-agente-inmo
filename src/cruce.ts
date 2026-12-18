import type { BusquedaGuardada, Inmueble, Lead, PropuestaCruce } from "./tipos.js";
import { formatoPrecio } from "./prompt.js";

/**
 * Cruce de la cartera con lo que buscan los contactos. Es una regla fija y explicable (sin IA):
 * cada propuesta lleva sus razones para que el comercial vea por qué se la sugerimos.
 */

const sinAcentos = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Lee el presupuesto tal como lo dijo el contacto y devuelve el máximo en euros.
 * «hasta 300.000 €» → 300000 · «300k» → 300000 · «entre 200 y 250 mil» → 250000 ·
 * «1,2 millones» → 1200000 · «900 €/mes» → 900. En compra, un número suelto pequeño son miles («250» → 250000).
 */
export function leerPresupuesto(texto: string | undefined, operacion?: "venta" | "alquiler"): number | null {
  if (!texto) return null;
  const t = sinAcentos(texto);
  const valores: number[] = [];
  const re = /(\d+(?:[.,]\d+)*)\s*(k\b|mil\b|millon(?:es)?\b|m\b|€|eur)?/g;
  let m: RegExpExecArray | null;
  // «entre 200 y 250 mil»: el multiplicador del último número vale para los anteriores
  let multiplicadorFinal = 1;
  const crudos: { n: number; mult: number | null }[] = [];
  while ((m = re.exec(t))) {
    let s = m[1];
    // 300.000 / 1.200,50 → número; 1,2 → decimal
    if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, "");
    else s = s.replace(/\./g, "").replace(",", ".");
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0) continue;
    const suf = m[2] ?? "";
    const mult = suf === "k" || suf === "mil" ? 1000 : suf.startsWith("millon") || suf === "m" ? 1_000_000 : null;
    if (mult) multiplicadorFinal = mult;
    crudos.push({ n, mult });
  }
  for (const c of crudos) {
    let v = c.n * (c.mult ?? (c.n < 1000 ? multiplicadorFinal : 1));
    if (operacion === "venta" && v < 5000) v *= 1000;
    valores.push(v);
  }
  return valores.length ? Math.max(...valores) : null;
}

/** Habitaciones que pide («3 habitaciones», «mínimo 2 dormitorios», «3 hab»). */
export function leerHabitaciones(texto: string | undefined): number | null {
  if (!texto) return null;
  const m = /(\d+)\s*(?:o mas\s*)?(?:hab|dorm|cuartos?)/.exec(sinAcentos(texto));
  return m ? Number(m[1]) : null;
}

/** Qué busca el contacto, deducido de su ficha y del piso por el que preguntó. */
export interface Busqueda {
  operacion: "venta" | "alquiler" | null;
  presupuestoMax: number | null;
  /** Precio del piso por el que preguntó (referencia si no dijo presupuesto) */
  precioReferencia: number | null;
  zonas: string[];
  /** true si ha dicho zonas él mismo (entonces fuera de ellas no encaja) */
  zonasDichas: boolean;
  habitacionesMin: number | null;
  /** true si las habitaciones las ha dicho él; false si se deducen del piso que preguntó */
  habitacionesDichas: boolean;
  /** Tipo de inmueble que busca (piso, casa…), solo en búsquedas guardadas */
  tipo?: string | null;
  /** Zonas escritas a mano: valen aunque no coincidan letra a letra con el barrio */
  zonasLibres?: boolean;
}

/** Una búsqueda guardada, en el mismo formato que la que se deduce de la conversación. */
export function busquedaGuardada(g: BusquedaGuardada): Busqueda {
  return {
    operacion: g.operacion,
    presupuestoMax: g.precioMax ?? null,
    precioReferencia: null,
    zonas: g.zonas,
    zonasDichas: g.zonas.length > 0,
    habitacionesMin: g.habitacionesMin ?? null,
    habitacionesDichas: g.habitacionesMin != null && g.habitacionesMin > 0,
    tipo: g.tipo ?? null,
    zonasLibres: true,
  };
}

/** Todo lo que busca un contacto: lo que se deduce de su ficha y sus búsquedas guardadas. */
export function busquedasDe(lead: Lead, inmuebles: Inmueble[]): Busqueda[] {
  return [busquedaDe(lead, inmuebles), ...(lead.busquedas ?? []).map(busquedaGuardada)];
}

/** La búsqueda del contacto a la que mejor encaja el inmueble (o null si no encaja con ninguna). */
export function encajaAlguna(bs: Busqueda[], i: Inmueble) {
  let mejor: { puntos: number; razones: string[] } | null = null;
  for (const b of bs) {
    const r = encaja(b, i);
    if (r && (!mejor || r.puntos > mejor.puntos)) mejor = r;
  }
  return mejor;
}

/** «Mercado - Zona Mercadona» encaja con el barrio «Mercado - Mercado»: basta con que coincida la zona grande o una contenga a la otra. */
function zonaParecida(zona: string, barrio: string) {
  const z = sinAcentos(zona).trim(), b = sinAcentos(barrio).trim();
  if (!z || !b) return false;
  if (z === b || (z.length > 3 && b.includes(z)) || (b.length > 3 && z.includes(b))) return true;
  const grande = (s: string) => s.split(" - ")[0].trim();
  return grande(z).length > 2 && grande(z) === grande(b);
}

export function busquedaDe(lead: Lead, inmuebles: Inmueble[]): Busqueda {
  const c = lead.cualificacion ?? {};
  const interes = inmuebles.find((i) => i.ref === lead.inmuebleRef);
  const opTexto = sinAcentos(c.operacion ?? "");
  const operacion = /alquil/.test(opTexto) ? "alquiler" : /compr|vent/.test(opTexto) ? "venta" : interes?.operacion ?? null;
  const prefs = sinAcentos(`${c.preferencias ?? ""} ${c.zona ?? ""} ${c.zonas ?? ""}`);
  const barrios = [...new Set(inmuebles.map((i) => i.barrio).filter(Boolean))];
  const zonas = new Set<string>();
  for (const b of barrios) if (b.length > 2 && prefs.includes(sinAcentos(b))) zonas.add(b);
  const zonasDichas = zonas.size > 0;
  if (interes?.barrio) zonas.add(interes.barrio);
  const habDichas = leerHabitaciones(c.preferencias);
  return {
    operacion,
    presupuestoMax: leerPresupuesto(c.presupuesto, operacion ?? undefined),
    precioReferencia: interes?.precio ?? null,
    zonas: [...zonas],
    zonasDichas,
    habitacionesMin: habDichas ?? (interes ? Math.max(0, interes.habitaciones - 1) : null),
    habitacionesDichas: habDichas !== null,
  };
}

/** Puntos mínimos para proponer un piso. */
export const PUNTOS_MINIMOS = 5;

/**
 * ¿Encaja este inmueble con lo que busca el contacto? Devuelve los puntos y las razones, o null si no encaja
 * (otra operación, se pasa del presupuesto, le faltan habitaciones o no sabemos lo bastante del contacto).
 */
export function encaja(b: Busqueda, i: Inmueble): { puntos: number; razones: string[] } | null {
  if (!b.operacion || b.operacion !== i.operacion) return null;
  const razones: string[] = [];
  let puntos = 0;
  const euros = (n: number) => formatoPrecio({ ...i, precio: Math.round(n) });

  if (b.presupuestoMax) {
    if (i.precio > b.presupuestoMax * 1.05) return null;
    puntos += 3;
    razones.push(`Precio dentro de su presupuesto (hasta ${euros(b.presupuestoMax)})`);
  } else if (b.precioReferencia) {
    if (Math.abs(i.precio - b.precioReferencia) > b.precioReferencia * 0.2) return null;
    puntos += 2;
    razones.push(`Precio parecido al del piso que preguntó (${euros(b.precioReferencia)})`);
  } else {
    return null; // sin ninguna pista de precio, la propuesta sería a ciegas
  }

  if (b.tipo) {
    if (!sinAcentos(i.titulo).includes(sinAcentos(b.tipo))) return null;
    puntos += 2;
    razones.push(`Es ${b.tipo.toLowerCase()}, lo que busca`);
  }

  if (b.zonas.length) {
    const z = b.zonas.find((x) => (b.zonasLibres ? zonaParecida(x, i.barrio) : sinAcentos(x) === sinAcentos(i.barrio)));
    if (z) {
      puntos += 3;
      razones.push(`En la zona que busca (${z})`);
    } else if (b.zonasDichas) {
      return null;
    }
  }

  if (b.habitacionesMin !== null) {
    if (i.habitaciones < b.habitacionesMin) return null;
    if (b.habitacionesDichas || i.habitaciones > 0) {
      puntos += b.habitacionesDichas ? 2 : 1;
      razones.push(`${i.habitaciones} habitaciones${b.habitacionesDichas ? ` (pide ${b.habitacionesMin} o más)` : ""}`);
    }
  }
  return puntos >= PUNTOS_MINIMOS ? { puntos, razones } : null;
}

/** Contactos con los que tiene sentido cruzar: siguen abiertos y no han cerrado ya operación. */
export function cruzables(leads: Lead[], conOperacion: Set<string>) {
  return leads.filter((l) => l.estado !== "descartado" && !conOperacion.has(l.id) && (l.telefono || l.email || l.telegramChatId || l.messengerId || l.instagramId));
}

/** Contactos a los que les encaja un inmueble, de más a menos puntos. */
export function aQuienLeEncaja(i: Inmueble, leads: Lead[], inmuebles: Inmueble[], motivo: PropuestaCruce["motivo"]) {
  if (i.estado !== "disponible") return [];
  return leads
    .filter((l) => motivo === "bajada" || motivo === "disponible" || l.inmuebleRef !== i.ref)
    .map((l) => ({ lead: l, r: encajaAlguna(busquedasDe(l, inmuebles), i) }))
    .filter((x): x is { lead: Lead; r: { puntos: number; razones: string[] } } => x.r !== null)
    .sort((a, b) => b.r.puntos - a.r.puntos);
}

/** Inmuebles disponibles que le encajan a un contacto (sin el que ya preguntó). */
export function queLeEncaja(lead: Lead, inmuebles: Inmueble[], limite = 5) {
  const bs = busquedasDe(lead, inmuebles);
  return inmuebles
    .filter((i) => i.estado === "disponible" && i.ref !== lead.inmuebleRef)
    .map((i) => ({ inmueble: i, r: encajaAlguna(bs, i) }))
    .filter((x): x is { inmueble: Inmueble; r: { puntos: number; razones: string[] } } => x.r !== null)
    .sort((a, b) => b.r.puntos - a.r.puntos)
    .slice(0, limite);
}

/** Qué ha cambiado en el inmueble que merezca avisar a los interesados (o null). */
export function motivoDeCambio(antes: Inmueble | undefined, despues: Inmueble): PropuestaCruce["motivo"] | null {
  if (despues.estado !== "disponible") return null;
  if (!antes) return "nuevo";
  if (antes.estado !== "disponible") return "disponible";
  if (despues.precio < antes.precio) return "bajada";
  return null;
}

/** Primer mensaje propuesto al contacto. El equipo lo puede cambiar antes de enviarlo. */
export function textoPropuesta(o: { nombre?: string | null; asistente: string; agencia: string; motivo: PropuestaCruce["motivo"]; inmueble: Inmueble; precioAntes?: number | null; esSuPiso: boolean }) {
  const hola = `Hola${o.nombre ? " " + o.nombre.split(" ")[0] : ""}, soy ${o.asistente}, de ${o.agencia}.`;
  const { titulo, barrio } = o.inmueble;
  const piso = barrio && !sinAcentos(titulo).includes(sinAcentos(barrio)) ? `${titulo} en ${barrio}` : titulo;
  const precio = formatoPrecio(o.inmueble);
  let cuerpo: string;
  if (o.esSuPiso && o.motivo === "bajada") cuerpo = `El piso por el que preguntaste, ${piso}, ha bajado de precio: ahora está en ${precio}.`;
  else if (o.esSuPiso && o.motivo === "disponible") cuerpo = `El piso por el que preguntaste, ${piso}, vuelve a estar disponible (${precio}).`;
  else if (o.motivo === "bajada") cuerpo = `Ha bajado de precio un piso que encaja con lo que buscas: ${piso}, ahora por ${precio}.`;
  else cuerpo = `Tenemos un piso que encaja con lo que buscas: ${piso}, por ${precio}.`;
  return `${hola} ${cuerpo} ¿Quieres que te pase fotos o te busco un hueco para verlo?`;
}
