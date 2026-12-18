import type { Canal, EstadoLead, MensajeVisible } from "./tipos.js";

/**
 * Ficha única de cliente: la misma persona puede escribir por WhatsApp, email, Telegram, Messenger
 * e Instagram. Aquí está la lógica pura (sin base de datos) para decidir si dos fichas son de la
 * misma persona y cómo se juntan sus datos. La base de datos la toca `Repo.unirLeads`.
 */

export const NOMBRE_CANAL: Record<Canal, string> = { whatsapp: "WhatsApp", email: "email", telegram: "Telegram", messenger: "Messenger", instagram: "Instagram" };

/** Lo mínimo de una ficha para buscar duplicados. */
export interface FichaParaCruce {
  id: string;
  nombre: string | null;
  telefonoNorm: string | null;
  email: string | null;
  telegramChatId: string | null;
  messengerId: string | null;
  instagramId: string | null;
  inmuebleRef: string | null;
  canal: Canal;
  creadoEn: string;
}

export interface PosibleDuplicado {
  a: string;
  b: string;
  /** Por qué parecen la misma persona, en palabras del panel. */
  motivos: string[];
  /** Mismo teléfono o email (fichas antiguas que no se unieron solas). */
  fuerte: boolean;
}

/** «José María Pérez», «jose.maria_perez» y «JOSÉ MARÍA PÉREZ» dan lo mismo. */
export function normalizarNombre(n: string | null | undefined): string[] {
  return String(n ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-zñ]+/g, " ")
    .split(" ")
    .filter((p) => p.length >= 2);
}

const emailNorm = (e: string | null | undefined) => (e ? e.trim().toLowerCase() : null) || null;
const telValido = (t: string | null | undefined) => (t && t.length >= 9 ? t : null);

/**
 * Dos fichas no pueden ser la misma persona si cada una tiene un dato del mismo tipo y son
 * distintos: otro teléfono, otro email, otra cuenta de Instagram, de Messenger o de Telegram.
 * Teléfono y email cuentan solo para las sugerencias: una persona puede tener dos móviles, pero
 * entonces lo decide alguien del equipo. Las cuentas de redes sí bloquean, porque una ficha solo
 * guarda una de cada.
 */
export function cuentasEnConflicto(a: Pick<FichaParaCruce, "telegramChatId" | "messengerId" | "instagramId">, b: typeof a): Canal | null {
  if (a.instagramId && b.instagramId && a.instagramId !== b.instagramId) return "instagram";
  if (a.messengerId && b.messengerId && a.messengerId !== b.messengerId) return "messenger";
  if (a.telegramChatId && b.telegramChatId && a.telegramChatId !== b.telegramChatId) return "telegram";
  return null;
}

function datosEnConflicto(a: FichaParaCruce, b: FichaParaCruce) {
  const ta = telValido(a.telefonoNorm), tb = telValido(b.telefonoNorm);
  if (ta && tb && ta !== tb) return true;
  const ea = emailNorm(a.email), eb = emailNorm(b.email);
  if (ea && eb && ea !== eb) return true;
  return Boolean(cuentasEnConflicto(a, b));
}

const HORA = 3_600_000;

/**
 * Parejas de fichas que pueden ser la misma persona y que no se han unido solas:
 * - mismo teléfono o email (fichas de antes de unir automáticamente),
 * - mismo nombre y apellidos,
 * - mismo nombre de pila y el mismo piso consultado con menos de 2 días de diferencia,
 * - el mismo piso consultado por otro canal con menos de 6 horas de diferencia y una de las dos sin nombre.
 * Nunca propone fichas con datos que se contradicen ni parejas que alguien ya marcó como distintas.
 */
export function posiblesDuplicados(fichas: FichaParaCruce[], distintos: Set<string> = new Set(), limite = 100): PosibleDuplicado[] {
  const porClave = new Map<string, FichaParaCruce[]>();
  const meter = (clave: string, f: FichaParaCruce) => porClave.set(clave, [...(porClave.get(clave) ?? []), f]);
  const nombres = new Map<string, string[]>();
  for (const f of fichas) {
    const n = normalizarNombre(f.nombre);
    nombres.set(f.id, n);
    const tel = telValido(f.telefonoNorm);
    if (tel) meter(`t:${tel}`, f);
    const em = emailNorm(f.email);
    if (em) meter(`e:${em}`, f);
    if (n.length >= 2) meter(`n:${n.join(" ")}`, f);
    if (f.inmuebleRef) meter(`r:${f.inmuebleRef.toLowerCase()}`, f);
  }
  const parejas = new Map<string, PosibleDuplicado & { reciente: number }>();
  const anotar = (x: FichaParaCruce, y: FichaParaCruce, motivo: string, fuerte = false) => {
    const [a, b] = x.id < y.id ? [x, y] : [y, x];
    const clave = `${a.id}|${b.id}`;
    if (distintos.has(clave)) return;
    const p = parejas.get(clave) ?? { a: a.id, b: b.id, motivos: [], fuerte: false, reciente: Math.max(Date.parse(a.creadoEn), Date.parse(b.creadoEn)) };
    if (!p.motivos.includes(motivo)) p.motivos.push(motivo);
    p.fuerte ||= fuerte;
    parejas.set(clave, p);
  };
  for (const [clave, grupo] of porClave) {
    if (grupo.length < 2 || grupo.length > 200) continue; // un piso con cientos de contactos no dice nada
    for (let i = 0; i < grupo.length; i++) {
      for (let j = i + 1; j < grupo.length; j++) {
        const x = grupo[i], y = grupo[j];
        if (clave.startsWith("t:")) {
          if (!cuentasEnConflicto(x, y)) anotar(x, y, "mismo teléfono", true);
          continue;
        }
        if (clave.startsWith("e:")) {
          if (!cuentasEnConflicto(x, y)) anotar(x, y, "mismo email", true);
          continue;
        }
        if (datosEnConflicto(x, y)) continue;
        if (clave.startsWith("n:")) {
          anotar(x, y, "mismo nombre y apellidos");
          continue;
        }
        // Mismo piso
        const nx = nombres.get(x.id)!, ny = nombres.get(y.id)!;
        const horas = Math.abs(Date.parse(x.creadoEn) - Date.parse(y.creadoEn)) / HORA;
        if (nx.length && ny.length && nx[0] === ny[0] && horas <= 48) anotar(x, y, `mismo nombre y mismo piso (${x.inmuebleRef})`);
        else if ((!nx.length || !ny.length) && x.canal !== y.canal && horas <= 6) anotar(x, y, `mismo piso (${x.inmuebleRef}) por otro canal con pocas horas de diferencia`);
      }
    }
  }
  return [...parejas.values()]
    .sort((p, q) => Number(q.fuerte) - Number(p.fuerte) || q.reciente - p.reciente)
    .slice(0, limite)
    .map(({ reciente: _, ...p }) => p);
}

// ---------- Juntar dos fichas ----------

const RANGO_ESTADO: Record<EstadoLead, number> = { descartado: 0, nuevo: 1, conversando: 2, cualificado: 3, visita_agendada: 4, humano: 5 };
const vacio = (v: unknown) => v === null || v === undefined || v === "";
const max = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
const min = (a: string | null, b: string | null) => (!a ? b : !b ? a : a < b ? a : b);
const iso = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
/** Momento de la última señal de vida de la ficha: su último mensaje o, si no hay, cuándo se creó. */
export const actividad = (f: any) => iso(f.ultimo_mensaje_lead_en) ?? iso(f.creado_en) ?? "";

/**
 * Qué columnas de la ficha principal cambian al absorber la otra (filas tal cual salen de la tabla
 * `leads`). Lo que estaba vacío se rellena, la etapa más avanzada gana, las fechas se combinan y el
 * canal pasa a ser el último por el que escribió. Un teléfono o email distinto no se pierde: queda
 * en las notas. Devuelve también lo que había antes en cada columna, para poder separarlas.
 */
export function juntarFichas(p: any, b: any): { cambios: Record<string, unknown>; antes: Record<string, unknown> } {
  const cambios: Record<string, unknown> = {};
  for (const col of ["nombre", "email", "telegram_chat_id", "messenger_id", "instagram_id", "inmueble_ref", "temperatura", "asunto_email", "borrador", "borrador_en"]) {
    if (vacio(p[col]) && !vacio(b[col])) cambios[col] = b[col];
  }
  const notas: string[] = [];
  if (vacio(p.telefono) && !vacio(b.telefono)) Object.assign(cambios, { telefono: b.telefono, telefono_norm: b.telefono_norm });
  else if (!vacio(b.telefono) && p.telefono_norm !== b.telefono_norm) notas.push(`Otro teléfono: ${b.telefono}`);
  if (!vacio(p.email) && !vacio(b.email) && String(p.email).toLowerCase() !== String(b.email).toLowerCase()) notas.push(`Otro email: ${b.email}`);
  if (!vacio(b.notas) && !String(p.notas ?? "").includes(b.notas)) notas.push(b.notas);
  if (notas.length) cambios.notas = [p.notas, ...notas].filter((x) => !vacio(x)).join("\n");
  if (vacio(p.comercial_id) && !vacio(b.comercial_id)) Object.assign(cambios, { comercial_id: b.comercial_id, asignado_en: b.asignado_en });

  const cual = { ...(b.cualificacion ?? {}), ...(p.cualificacion ?? {}) };
  if (JSON.stringify(cual) !== JSON.stringify(p.cualificacion ?? {})) cambios.cualificacion = cual;
  const busquedasP: { id: string }[] = p.busquedas ?? [];
  const nuevas = ((b.busquedas ?? []) as { id: string }[]).filter((x) => !busquedasP.some((y) => y.id === x.id));
  if (nuevas.length) cambios.busquedas = [...busquedasP, ...nuevas];

  if (RANGO_ESTADO[b.estado as EstadoLead] > RANGO_ESTADO[p.estado as EstadoLead]) cambios.estado = b.estado;
  // El asistente contesta por el último canal por el que escribió el cliente
  if (actividad(b) > actividad(p) && b.canal !== p.canal) Object.assign(cambios, { canal: b.canal, seguimientos_enviados: b.seguimientos_enviados });

  const fechas: [string, (a: string | null, b: string | null) => string | null][] = [
    ["ultimo_mensaje_lead_en", max], ["ultimo_mensaje_agente_en", max], ["primera_respuesta_en", min], ["creado_en", min],
  ];
  for (const [col, f] of fechas) {
    const v = f(iso(p[col]), iso(b[col]));
    if (v !== iso(p[col])) cambios[col] = v;
  }
  const antes: Record<string, unknown> = {};
  for (const col of Object.keys(cambios)) antes[col] = p[col] ?? null;
  return { cambios, antes };
}

/** Canales por los que se puede escribir a una ficha (por los datos que tiene). */
export function canalesDeFicha(f: { telefono?: string | null; email?: string | null; telegram_chat_id?: string | null; messenger_id?: string | null; instagram_id?: string | null }): Canal[] {
  return [
    f.telefono && "whatsapp",
    f.email && "email",
    f.telegram_chat_id && "telegram",
    f.messenger_id && "messenger",
    f.instagram_id && "instagram",
  ].filter(Boolean) as Canal[];
}

/** La conversación de la otra ficha, en texto, para que el asistente sepa lo que ya se habló por ahí. */
export function transcripcion(mensajes: MensajeVisible[], nombre: string | null, max = 30) {
  const quien = { lead: nombre || "Cliente", agente: "Asistente", comercial: "Agencia", sistema: "Nota" } as const;
  return mensajes
    .filter((m) => m.de !== "sistema")
    .slice(-max)
    .map((m) => `${quien[m.de]} (${NOMBRE_CANAL[m.canal] ?? m.canal}): ${m.texto.length > 500 ? m.texto.slice(0, 500) + "…" : m.texto}`)
    .join("\n");
}

export const MOTIVO_UNION: Record<string, string> = { telefono: "mismo teléfono", email: "mismo email", manual: "unidas a mano" };
