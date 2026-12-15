import type { BusquedaGuardada, Comercial, EstadoInmueble, FichaInmueble, PrivadoInmueble } from "./tipos.js";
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
 * Los datos del propietario y la captación van a la parte privada del inmueble: solo los ve el equipo,
 * nunca el asistente.
 */

export const HOST_FOTOS_INMOPC = "storage.inmovirtual.es";
const MAX_FOTOS = 24;

export interface InmuebleInmopc {
  ref: string; tipo?: string; oper?: string; estado?: string; precio?: string; zona?: string; pob?: string;
  util?: string; const?: string; parc?: string; planta?: string; dorm?: string; ban?: string; aseo?: string;
  asc?: string; trast?: string; gar?: string; dir?: string; desc?: string; sit?: Record<string, string>;
  cal?: string; car?: string; alr?: string; zc?: string; fotos?: string;
  /** Propietario: «Nombre|tel|tel|móvil|email» (los huecos vienen vacíos) */
  prop?: string; capt?: string; alta?: string;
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
  /** Todas sus demandas (como mucho 10, de la más reciente a la más antigua) como búsquedas guardadas */
  busquedas: BusquedaGuardada[];
  notas: string;
}

export interface ResultadoInmopc {
  inmuebles: ReturnType<typeof esquemaInmueble.parse>[];
  /** Enlaces de las fotos de cada referencia, en orden (como mucho 12) */
  fotos: Record<string, string[]>;
  contactos: ContactoImportado[];
  errores: { ref?: string; codigo?: string; error: string }[];
  /** Demandas que no se importan (sin teléfono válido) */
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
  return lista.map((x) => x.slice(0, 100)).slice(0, 30);
}

/** Apartados de calidades que usa InmoPC («Tipo de Suelo:Cerámica Ventanas:Climalit…», todo en una línea). */
const APARTADOS_CALIDADES: [string, string][] = [
  ["Tipo de Suelo", "Suelo"], ["Tipo de Techo", "Techo"], ["Ventanas", "Ventanas"], ["Puertas", "Puertas"],
  ["Amueblado", "Amueblado"], ["Climatización", "Climatización"], ["Calefacción", "Calefacción"],
  ["Agua Caliente", "Agua caliente"], ["Cocina", "Cocina"], ["Carpintería", "Carpintería"],
];

/** «Tipo de Suelo:Cerámica Ventanas:PVC/ Climalit» → { Suelo: "Cerámica", Ventanas: "PVC/ Climalit" } */
export function calidadesDe(cal?: string): Record<string, string> {
  const texto = limpio(cal);
  const posiciones: { i: number; clave: string; nombre: string }[] = [];
  for (const [clave, nombre] of APARTADOS_CALIDADES) {
    const i = texto.indexOf(`${clave}:`);
    if (i >= 0) posiciones.push({ i, clave, nombre });
  }
  posiciones.sort((a, b) => a.i - b.i);
  const r: Record<string, string> = {};
  posiciones.forEach((p, k) => {
    const valor = limpio(texto.slice(p.i + p.clave.length + 1, posiciones[k + 1]?.i ?? texto.length)).replace(/[.,]+$/, "");
    if (valor) r[p.nombre] = valor.slice(0, 150);
  });
  return r;
}

function fichaDe(i: InmuebleInmopc): FichaInmueble {
  const sit = i.sit ?? {};
  const t = (k: string, max: number) => limpio(sit[k]).slice(0, max) || undefined;
  const util = n(i.util), construidos = n(i.const);
  const cerca = (i.alr ?? "").split(",").map(limpio).filter(Boolean).map((x) => x.slice(0, 60)).slice(0, 20);
  const calidades = calidadesDe(i.cal);
  const ficha: FichaInmueble = {
    conservacion: t("Estado General", 60),
    situacion: t("Situación", 60),
    antiguedad: t("Antigüedad", 40),
    orientacion: t("Orientación", 40),
    vistas: t("Vistas", 80),
    ...(construidos && construidos !== util ? { m2Construidos: construidos } : {}),
    ...(n(i.parc) ? { parcela: n(i.parc) } : {}),
    ...(Object.keys(calidades).length ? { calidades } : {}),
    ...(cerca.length ? { cerca } : {}),
  };
  return Object.fromEntries(Object.entries(ficha).filter(([, v]) => v !== undefined)) as FichaInmueble;
}

/** Propietario, captación y fecha de alta: solo para el equipo. */
export function privadoDe(i: InmuebleInmopc): PrivadoInmueble {
  const partes = (i.prop ?? "").split("|").map(limpio);
  const telefono = partes.slice(1).find((x) => /^\+?[\d\s]{9,15}$/.test(x))?.replace(/\s/g, "");
  const email = partes.slice(1).find((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  const p: PrivadoInmueble = {
    propietario: partes[0]?.slice(0, 120) || undefined,
    telefono,
    email: email?.slice(0, 200),
    captacion: limpio(i.capt).replace(/^Internet-Pagina Web$/i, "Web").replace(/^Portal - /i, "Portal: ").slice(0, 60) || undefined,
    alta: limpio(i.alta).slice(0, 20) || undefined,
  };
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as PrivadoInmueble;
}

/** Texto del anuncio, más lo que no tiene sitio en la ficha (ubicación, calificación y aseos). */
function descripcionDe(i: InmuebleInmopc): string | undefined {
  const partes: string[] = [];
  if (limpio(i.desc)) partes.push((i.desc ?? "").trim());
  const sit = i.sit ?? {};
  const datos = ["Ubicación", "Calif.Oficial"].filter((k) => sit[k]).map((k) => `${k === "Calif.Oficial" ? "Calificación" : k}: ${sit[k]}`);
  if (n(i.aseo)) datos.push(`${n(i.aseo)} aseo${n(i.aseo) > 1 ? "s" : ""}`);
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

/** Zonas de una demanda como lista: «Almendralejo (Centro - Colegio, San Marcos...» → ["Centro - Colegio", "San Marcos"].
 *  InmoPC corta la lista con «...»: el trozo cortado se descarta. Si la zona es el pueblo entero, la lista queda vacía. */
export function zonasDeDemanda(d: DemandaInmopc): { zonas: string[]; cortada: boolean } {
  const z = limpio(d.Zona);
  const cortada = /\.\.\.$/.test(z);
  const m = /^([^(]+)\((.*?)\)?$/.exec(z.replace(/\.\.\.$/, ""));
  if (!m) return { zonas: [], cortada };
  const pueblo = limpio(m[1]).toLowerCase();
  let zonas = m[2].split(",").map(limpio).filter(Boolean);
  if (cortada) zonas = zonas.slice(0, -1);
  zonas = zonas.filter((x) => x.toLowerCase() !== pueblo);
  return { zonas: [...new Set(zonas)].slice(0, 10), cortada };
}

/** «Local Com.» → «Local», «Atico» → «Atico» (el cruce compara sin tildes con el título del inmueble). */
const tipoDemanda = (s?: string) => limpio(s).replace(/\s+\S+\.$/, "").replace(/\.$/, "");

function busquedaDeDemanda(d: DemandaInmopc): BusquedaGuardada {
  const tope = numeroEs(d["Valor Máx."] ?? "") ?? 0;
  const dorm = Math.round(n(d["Dorm."]));
  const tipo = tipoDemanda(d["Tipo Inmueble"]);
  const { zonas, cortada } = zonasDeDemanda(d);
  const notas = [
    `InmoPC ${d["Cod."] ?? ""}`.trim(),
    cortada && "InmoPC no daba todas sus zonas",
    limpio(d.Observaciones).slice(0, 200),
  ].filter(Boolean).join(" · ").slice(0, 300);
  return {
    id: `inmopc-${d["Cod."] ?? Math.random().toString(36).slice(2)}`,
    operacion: /alquil/i.test(d["Oper."] ?? "") ? "alquiler" : "venta",
    ...(tipo ? { tipo: tipo.slice(0, 40) } : {}),
    ...(tope > 0 ? { precioMax: tope } : {}),
    ...(dorm > 0 ? { habitacionesMin: Math.min(dorm, 20) } : {}),
    zonas,
    notas,
    creada: fechaAlta(d["Fec. Alta"]),
  };
}

/** «12/03/2024» → ISO; si no se entiende, la fecha de hoy. */
function fechaAlta(s?: string) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(limpio(s));
  return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])).toISOString() : new Date().toISOString();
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
      ficha: fichaDe(i),
      privado: privadoDe(i),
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

  // Demandas: un contacto por teléfono. Sus datos salen de la más reciente (código mayor) y cada demanda
  // queda como una búsqueda guardada, para cruzarla con la cartera.
  const porTelefono = new Map<string, DemandaInmopc[]>();
  let descartadas = 0;
  const ordenadas = [...(datos.demandas ?? [])].sort((a, b) => Number(b["Cod."] ?? 0) - Number(a["Cod."] ?? 0));
  for (const d of ordenadas) {
    const tel = limpio(d.Movil || d["Tel. Domicilio"]).replace(/\s/g, "");
    if (!/^\+?\d{9,15}$/.test(tel)) {
      descartadas++;
      continue;
    }
    porTelefono.set(tel, [...(porTelefono.get(tel) ?? []), d]);
  }
  const contactos: ContactoImportado[] = [...porTelefono].map(([telefono, ds]) => {
    const d = ds[0];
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
    const notas = ds
      .map((x) => [
        `Demanda importada de InmoPC (código ${x["Cod."]}${x["Fec. Alta"] ? `, alta el ${x["Fec. Alta"]}` : ""}).`,
        limpio(x.Observaciones) && `Observaciones: ${limpio(x.Observaciones)}`,
      ].filter(Boolean).join("\n"))
      .join("\n")
      .slice(0, 2000);
    const nombrada = ds.map((x) => /referencia\s*(\d+)/i.exec(x.Observaciones ?? "")?.[1]).find((r) => r && inmuebles.some((i) => i.ref === r));
    return {
      codigo: String(d["Cod."] ?? ""),
      ...(nombrada ? { inmuebleRef: nombrada } : {}),
      nombre: limpio(d.Cliente).slice(0, 120) || "Sin nombre",
      telefono,
      cualificacion,
      busquedas: ds.slice(0, 10).map(busquedaDeDemanda),
      notas,
    };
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
