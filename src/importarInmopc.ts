import type { Comercial, EstadoInmueble } from "./tipos.js";
import { esquemaInmueble } from "./validacion.js";
import { numeroEs } from "./importar.js";

/**
 * Importación desde InmoPC (crm*.inmovirtual.es). Lee el JSON que se saca de su CRM con la cartera
 * activa y las demandas, y lo convierte a inmuebles y contactos de nuestro panel.
 *
 * Formato de entrada (lo que se ve en sus listados y fichas):
 *  - inmuebles: { ref, tipo, oper, estado, precio, zona, pob, util, const, parc, planta, dorm, ban, aseo, asc, trast,
 *    gar, dir, desc, sit: {Estado General, Antigüedad…}, cal, car, alr, zc, fotos: "<prefijo>:1,2,3" }
 *  - demandas: { "Cod.", Cliente, Movil, "Tel. Domicilio", "Oper.", "Valor Máx.", "Tipo Inmueble", "Dorm.", Zona,
 *    Observaciones, "Fec. Alta" }
 *
 * Los datos del propietario no se importan: son de la agencia y el asistente no los necesita.
 */

export const HOST_FOTOS_INMOPC = "storage.inmovirtual.es";
const MAX_FOTOS = 24;

export interface InmuebleInmopc {
  ref: string; tipo?: string; oper?: string; estado?: string; precio?: string; zona?: string; pob?: string;
  util?: string; const?: string; parc?: string; planta?: string; dorm?: string; ban?: string; aseo?: string;
  asc?: string; trast?: string; gar?: string; dir?: string; desc?: string; sit?: Record<string, string>;
  cal?: string; car?: string; alr?: string; zc?: string; fotos?: string;
}
export type DemandaInmopc = Record<string, string | undefined>;
export interface ExportacionInmopc { inmuebles?: InmuebleInmopc[]; demandas?: DemandaInmopc[] }

export interface ContactoImportado {
  codigo: string;
  nombre: string;
  telefono: string;
  /** Inmueble por el que preguntó, si la demanda lo nombra y está en la cartera importada */
  inmuebleRef?: string;
  cualificacion: Record<string, string>;
  notas: string;
}

export interface ResultadoInmopc {
  inmuebles: ReturnType<typeof esquemaInmueble.parse>[];
  /** Enlaces de las fotos de cada referencia, en orden (como mucho 12) */
  fotos: Record<string, string[]>;
  contactos: ContactoImportado[];
  errores: { ref?: string; codigo?: string; error: string }[];
  /** Demandas que no se importan (sin teléfono o repetidas) */
  descartadas: number;
}

const n = (s?: string) => (s ? numeroEs(s) ?? 0 : 0);
const limpio = (s?: string) => (s ?? "").replace(/\s+/g, " ").trim();
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

function estadoDe(s?: string): EstadoInmueble {
  const t = (s ?? "").toLowerCase();
  if (/baja|fuera de/.test(t)) return "retirado";
  if (/reserv|pendiente/.test(t)) return "reservado";
  if (/alquilad/.test(t)) return "alquilado";
  if (/vend/.test(t)) return "vendido";
  return "disponible";
}

/** «Calle Ortega y Muñoz, 2, 2ª Planta, Puerta: D, C.P: 06200, Almendralejo (Badajoz)» → «Calle Ortega y Muñoz, Almendralejo». Sin número ni puerta. */
export function direccionPublica(dir: string | undefined, poblacion: string | undefined): string {
  const calle = limpio(dir).split(",")[0].trim();
  const pob = limpio(poblacion) || /,\s*([^,(]+?)\s*(\(|$)/.exec(limpio(dir).split("C.P:").pop() ?? "")?.[1] || "";
  return [calle, pob].filter(Boolean).join(", ");
}

/** Extras que el asistente puede usar para responder: ascensor, garaje, piscina, colegios cerca… */
function extrasDe(i: InmuebleInmopc): string[] {
  const lista: string[] = [];
  if (n(i.asc) > 0) lista.push("Ascensor");
  if (n(i.gar) > 0) lista.push(n(i.gar) > 1 && n(i.gar) < 10 ? `Garaje (${n(i.gar)} plazas)` : "Garaje");
  if (n(i.trast) > 0) lista.push("Trastero");
  const vistos = new Set(lista.map((x) => x.toLowerCase()));
  for (const x of [i.car, i.zc].flatMap((s) => (s ?? "").split(","))) {
    const v = limpio(x);
    // InmoPC repite «Adaptado a discapacidad(os) bloque» y apunta cosas obvias («Baños», «Cocina»)
    if (!v || /^(baños|cocina|agua|acceso desde la calle|adaptado a discapacitados bloque)$/i.test(v)) continue;
    if (vistos.has(v.toLowerCase())) continue;
    vistos.add(v.toLowerCase());
    lista.push(v);
  }
  const alrededores = limpio(i.alr);
  if (alrededores) lista.push(`Cerca: ${alrededores}`.slice(0, 100));
  return lista.map((x) => x.slice(0, 100)).slice(0, 30);
}

/** Texto del anuncio más los datos de la ficha que no tienen campo propio (estado, antigüedad, calidades…). */
function descripcionDe(i: InmuebleInmopc): string | undefined {
  const partes: string[] = [];
  if (limpio(i.desc)) partes.push((i.desc ?? "").trim());
  const sit = i.sit ?? {};
  const datos = ["Estado General", "Situación", "Antigüedad", "Orientación", "Vistas", "Ubicación", "Calif.Oficial"]
    .filter((k) => sit[k])
    .map((k) => `${k === "Estado General" ? "Estado" : k === "Calif.Oficial" ? "Calificación" : k}: ${sit[k]}`);
  const sup: string[] = [];
  if (n(i.const)) sup.push(`${n(i.const)} m² construidos`);
  if (n(i.util) && n(i.const) && n(i.util) !== n(i.const)) sup.push(`${n(i.util)} m² útiles`);
  if (n(i.parc)) sup.push(`parcela de ${n(i.parc)} m²`);
  if (n(i.aseo)) sup.push(`${n(i.aseo)} aseo${n(i.aseo) > 1 ? "s" : ""}`);
  if (sup.length) datos.push(`Superficie: ${sup.join(", ")}`);
  if (limpio(i.cal)) datos.push(`Calidades: ${limpio(i.cal)}`);
  if (datos.length) partes.push(datos.map((x) => x.replace(/[.\s]+$/, "")).join(". ") + ".");
  const t = partes.join("\n\n").trim();
  return t ? t.slice(0, 4000) : undefined;
}

function tituloDe(i: InmuebleInmopc): string {
  const tipo = limpio(i.tipo).replace(/\.$/, "").replace(/^Local Com$/i, "Local comercial").replace(/^Finca Rúst$/i, "Finca rústica") || "Inmueble";
  const dorm = n(i.dorm);
  const conDorm = dorm > 0 && /piso|casa|chalet|adosado|duplex|dúplex|ático|atico|apartamento|estudio/i.test(tipo);
  const zona = limpio(i.zona);
  const pob = limpio(i.pob);
  const donde = zona && pob && !zona.toLowerCase().includes(pob.toLowerCase()) ? `${zona} (${pob})` : zona || pob;
  const op = /alquil/i.test(i.oper ?? "") ? "en alquiler" : "en venta";
  return `${capital(tipo)}${conDorm ? ` de ${dorm} dormitorio${dorm > 1 ? "s" : ""}` : ""} ${op}${donde ? ` en ${donde}` : ""}`.slice(0, 200);
}

function fotosDe(i: InmuebleInmopc): string[] {
  const m = /^(\d+):([\d,]+)$/.exec(i.fotos ?? "");
  if (!m) return [];
  return m[2].split(",").slice(0, MAX_FOTOS).map((k) => `https://${HOST_FOTOS_INMOPC}/fotos/inmuebles/${m[1].slice(0, 5)}/${m[1]}_${k}.jpg`);
}

/** Zona de la demanda sin la provincia: «Almendralejo (Centro - Colegio, Centro...» → «Almendralejo, Centro - Colegio, Centro». */
function zonaDemanda(d: DemandaInmopc): string {
  const z = limpio(d.Zona).replace(/\.\.\.$/, "").replace(/\s*\(\s*/, ", ").replace(/\)\s*$/, "");
  return z || limpio(d["Población"]).replace(/^Badajoz \((.+)\)$/, "$1");
}

export function convertirInmopc(datos: ExportacionInmopc, comerciales: Comercial[]): ResultadoInmopc {
  const errores: ResultadoInmopc["errores"] = [];
  const inmuebles: ResultadoInmopc["inmuebles"] = [];
  const fotos: ResultadoInmopc["fotos"] = {};
  const comercial = comerciales.find((c) => c.activo)?.id;

  for (const i of datos.inmuebles ?? []) {
    const ref = limpio(i.ref).replace(/\s+/g, "-");
    if (!comercial) {
      errores.push({ ref, error: "Añade antes un comercial en Equipo" });
      continue;
    }
    if (/traspas/i.test(i.oper ?? "")) {
      errores.push({ ref, error: "Los traspasos no se importan" });
      continue;
    }
    const candidato = {
      ref,
      titulo: tituloDe(i),
      operacion: /alquil/i.test(i.oper ?? "") ? "alquiler" : "venta",
      precio: numeroEs(i.precio ?? ""),
      barrio: limpio(i.zona) || limpio(i.pob),
      direccion: direccionPublica(i.dir, i.pob),
      m2: n(i.util) || n(i.const),
      habitaciones: Math.round(n(i.dorm)),
      banos: Math.round(n(i.ban)),
      planta: limpio(i.planta),
      extras: extrasDe(i),
      comunidad: numeroEs(i.sit?.["G.Comunidad"] ?? "") || undefined,
      descripcion: descripcionDe(i),
      estado: estadoDe(i.estado),
      comercial,
    };
    const r = esquemaInmueble.safeParse(candidato);
    if (!r.success) {
      errores.push({ ref, error: r.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") });
      continue;
    }
    inmuebles.push(Object.fromEntries(Object.entries(r.data).filter(([, x]) => x !== undefined)) as typeof r.data);
    const f = fotosDe(i);
    if (f.length) fotos[ref] = f;
  }

  // Demandas: un contacto por teléfono (si tiene varias, se queda la más reciente, que es la de código mayor)
  const porTelefono = new Map<string, DemandaInmopc>();
  let descartadas = 0;
  const ordenadas = [...(datos.demandas ?? [])].sort((a, b) => Number(b["Cod."] ?? 0) - Number(a["Cod."] ?? 0));
  for (const d of ordenadas) {
    const tel = limpio(d.Movil || d["Tel. Domicilio"]).replace(/\s/g, "");
    if (!/^\+?\d{9,15}$/.test(tel) || porTelefono.has(tel)) {
      descartadas++;
      continue;
    }
    porTelefono.set(tel, d);
  }
  const contactos: ContactoImportado[] = [...porTelefono].map(([telefono, d]) => {
    const alquiler = /alquil/i.test(d["Oper."] ?? "");
    const tope = numeroEs(d["Valor Máx."] ?? "") ?? 0;
    const tipo = limpio(d["Tipo Inmueble"]);
    const dorm = n(d["Dorm."]);
    const cualificacion: Record<string, string> = { operacion: alquiler ? "alquiler" : "compra" };
    if (tope > 0) cualificacion.presupuesto = `hasta ${tope.toLocaleString("es-ES")} €${alquiler ? "/mes" : ""}`;
    const zona = zonaDemanda(d);
    if (zona) cualificacion.zona = zona;
    const prefs = [tipo && tipo.toLowerCase(), dorm > 0 && `${dorm} dormitorios`].filter(Boolean).join(", ");
    if (prefs) cualificacion.preferencias = prefs;
    const notas = [
      `Demanda importada de InmoPC (código ${d["Cod."]}${d["Fec. Alta"] ? `, alta el ${d["Fec. Alta"]}` : ""}).`,
      limpio(d.Observaciones) && `Observaciones: ${limpio(d.Observaciones)}`,
    ].filter(Boolean).join("\n");
    const nombrada = /referencia\s*(\d+)/i.exec(d.Observaciones ?? "")?.[1];
    const inmuebleRef = nombrada && inmuebles.some((i) => i.ref === nombrada) ? nombrada : undefined;
    return { codigo: String(d["Cod."] ?? ""), ...(inmuebleRef ? { inmuebleRef } : {}), nombre: limpio(d.Cliente).slice(0, 120) || "Sin nombre", telefono, cualificacion, notas };
  });

  return { inmuebles, fotos, contactos, errores, descartadas };
}

/** ¿Es un enlace de foto de InmoPC? (solo se descargan fotos de su almacén) */
export function esFotoInmopc(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === HOST_FOTOS_INMOPC && /^\/fotos\/inmuebles\/\d+\/\d+_\d+\.jpe?g$/.test(u.pathname);
  } catch {
    return false;
  }
}
