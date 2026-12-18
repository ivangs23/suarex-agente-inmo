import { sinFormula } from "./csv.js";
import type { Comercial } from "./tipos.js";
import { esquemaInmueble } from "./validacion.js";

/**
 * Importación de la cartera desde un CSV (lo que exporta Excel, Google Sheets o el CRM).
 * Acepta separador «;», «,» o tabulador, cabeceras en español con o sin tildes y precios
 * con formato español («289.000 €»).
 */

/** Lee un CSV con comillas al estilo Excel. Devuelve filas de celdas. */
export function leerCsv(texto: string): string[][] {
  const t = texto.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const primera = t.split("\n", 1)[0] ?? "";
  const sep = [";", "\t", ","].map((s) => [s, contarFuera(primera, s)] as const).sort((a, b) => b[1] - a[1])[0][0];
  const filas: string[][] = [];
  let fila: string[] = [];
  let celda = "";
  let comillas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (comillas) {
      if (c === '"' && t[i + 1] === '"') { celda += '"'; i++; }
      else if (c === '"') comillas = false;
      else celda += c;
    } else if (c === '"' && celda === "") comillas = true;
    else if (c === sep) { fila.push(celda); celda = ""; }
    else if (c === "\n") { fila.push(celda); filas.push(fila); fila = []; celda = ""; }
    else celda += c;
  }
  if (celda !== "" || fila.length) { fila.push(celda); filas.push(fila); }
  return filas.filter((f) => f.some((x) => x.trim() !== ""));
}

function contarFuera(linea: string, sep: string) {
  let n = 0;
  let q = false;
  for (const c of linea) {
    if (c === '"') q = !q;
    else if (c === sep && !q) n++;
  }
  return n;
}

const normalizar = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");

/** Cabecera normalizada → campo del inmueble. */
const ALIAS: Record<string, string> = {
  ref: "ref", referencia: "ref", codigo: "ref", id: "ref",
  titulo: "titulo", nombre: "titulo", anuncio: "titulo",
  operacion: "operacion", tipooperacion: "operacion", tipo: "operacion",
  precio: "precio", precioeur: "precio", importe: "precio",
  barrio: "barrio", zona: "barrio", localidad: "barrio",
  direccion: "direccion", calle: "direccion",
  m2: "m2", metros: "m2", superficie: "m2", metroscuadrados: "m2", superficiem2: "m2",
  habitaciones: "habitaciones", hab: "habitaciones", dormitorios: "habitaciones",
  banos: "banos", aseos: "banos",
  planta: "planta", altura: "planta",
  extras: "extras", caracteristicas: "extras", equipamiento: "extras",
  comunidad: "comunidad", gastosdecomunidad: "comunidad", comunidadmes: "comunidad",
  ibi: "ibi", ibiano: "ibi",
  condiciones: "condiciones", requisitos: "condiciones",
  descripcion: "descripcion", description: "descripcion", textoanuncio: "descripcion", observacionespublicas: "descripcion",
  estado: "estado", disponibilidad: "estado",
  comercial: "comercial", agente: "comercial", responsable: "comercial",
  url: "url", enlace: "url", link: "url", enlaceanuncio: "url", urlanuncio: "url", web: "url",
};

export const CABECERAS_PLANTILLA = ["ref", "titulo", "operacion", "precio", "barrio", "direccion", "m2", "habitaciones", "banos", "planta", "extras", "comunidad", "ibi", "condiciones", "descripcion", "estado", "comercial", "url"];

/** «289.000 €» → 289000 · «1.150,50» → 1150.5 · «92 m²» → 92 */
export function numeroEs(s: string): number | undefined {
  let t = s.replace(/m²|m2|€|eur|\s/gi, "");
  if (!t) return undefined;
  if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else t = t.replace(/[.,](?=\d{3}(\D|$))/g, "");
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

function operacionDe(s: string) {
  const n = normalizar(s);
  if (/alquil|renta|arrend/.test(n)) return "alquiler";
  if (/vent|compra/.test(n)) return "venta";
  return s.trim().toLowerCase();
}

function estadoDe(s: string) {
  const n = normalizar(s);
  if (!n || /disponible|activo|libre|^si$/.test(n)) return "disponible";
  if (/reserv|senal|arras/.test(n)) return "reservado";
  if (/vendid/.test(n)) return "vendido";
  if (/alquilad/.test(n)) return "alquilado";
  if (/baja|retirad|fuera/.test(n)) return "retirado";
  return s.trim().toLowerCase();
}

export interface ResultadoImportacion {
  inmuebles: ReturnType<typeof esquemaInmueble.parse>[];
  errores: { fila: number; ref?: string; error: string }[];
  columnasIgnoradas: string[];
}

export function filasAInmuebles(csv: string, comerciales: Comercial[]): ResultadoImportacion {
  const filas = leerCsv(csv);
  if (filas.length < 2) return { inmuebles: [], errores: [{ fila: 1, error: "El archivo no tiene filas de datos" }], columnasIgnoradas: [] };
  const cab = filas[0].map((c) => ALIAS[normalizar(c)]);
  const columnasIgnoradas = filas[0].filter((_, i) => !cab[i]).map((c) => c.trim()).filter(Boolean);
  if (!cab.includes("ref") || !cab.includes("precio")) {
    return { inmuebles: [], errores: [{ fila: 1, error: "Faltan las columnas «ref» y «precio» en la cabecera" }], columnasIgnoradas };
  }
  const activos = comerciales.filter((c) => c.activo);
  const buscarComercial = (s: string) => {
    const n = normalizar(s);
    if (!n) return activos[0]?.id;
    return comerciales.find((c) => c.id === s.trim() || normalizar(c.email) === n || normalizar(c.nombre) === n || normalizar(c.nombre).startsWith(n))?.id;
  };

  const inmuebles: ResultadoImportacion["inmuebles"] = [];
  const errores: ResultadoImportacion["errores"] = [];
  const vistos = new Set<string>();
  filas.slice(1).forEach((f, i) => {
    const n = i + 2;
    const v: Record<string, string> = {};
    cab.forEach((campo, j) => { if (campo && v[campo] === undefined) v[campo] = (f[j] ?? "").trim(); });
    const ref = v.ref?.replace(/\s+/g, "-");
    if (!ref) return void errores.push({ fila: n, error: "Sin referencia" });
    if (vistos.has(ref)) return void errores.push({ fila: n, ref, error: "Referencia repetida en el archivo" });
    vistos.add(ref);
    const comercial = buscarComercial(v.comercial ?? "");
    if (!comercial) return void errores.push({ fila: n, ref, error: v.comercial ? `No hay ningún comercial «${v.comercial}»` : "Añade antes un comercial en Equipo" });
    const candidato = {
      ref,
      titulo: v.titulo || `${v.operacion ? operacionDe(v.operacion) : "Inmueble"} ${ref}`,
      operacion: operacionDe(v.operacion ?? "venta") || "venta",
      precio: numeroEs(v.precio ?? ""),
      barrio: v.barrio ?? "",
      direccion: v.direccion ?? "",
      m2: numeroEs(v.m2 ?? "") ?? 0,
      habitaciones: numeroEs(v.habitaciones ?? "") ?? 0,
      banos: numeroEs(v.banos ?? "") ?? 0,
      planta: v.planta ?? "",
      extras: (v.extras ?? "").split(/[|,;\n]/).map((x) => x.trim()).filter(Boolean),
      comunidad: numeroEs(v.comunidad ?? ""),
      ibi: numeroEs(v.ibi ?? ""),
      condiciones: v.condiciones || undefined,
      descripcion: v.descripcion || undefined,
      estado: estadoDe(v.estado ?? ""),
      comercial,
      url: v.url || undefined,
    };
    const r = esquemaInmueble.safeParse(candidato);
    if (r.success) inmuebles.push(Object.fromEntries(Object.entries(r.data).filter(([, x]) => x !== undefined)) as typeof r.data);
    else errores.push({ fila: n, ref, error: r.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") });
  });
  return { inmuebles, errores, columnasIgnoradas };
}

/** Exporta la cartera al mismo formato que se importa (separador «;», como el Excel español). */
export function inmueblesACsv(inmuebles: Record<string, unknown>[], comerciales: Comercial[]): string {
  const celda = (x: unknown) => {
    const s = sinFormula(Array.isArray(x) ? x.join(", ") : x == null ? "" : String(x));
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const nombre = (id: unknown) => comerciales.find((c) => c.id === id)?.nombre ?? "";
  const lineas = inmuebles.map((i) => CABECERAS_PLANTILLA.map((k) => celda(k === "comercial" ? nombre(i[k]) : i[k])).join(";"));
  return "﻿" + [CABECERAS_PLANTILLA.join(";"), ...lineas].join("\r\n") + "\r\n";
}
