import type { UsoModelo } from "./consumo.js";
import { cifrar, descifrar } from "./cifrado.js";
import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Db } from "./db/index.js";
import { actividad, canalesDeFicha, cuentasEnConflicto, juntarFichas, MOTIVO_UNION, NOMBRE_CANAL, transcripcion, type FichaParaCruce } from "./fichaUnica.js";
import type { Aviso, Canal, Comercial, ContactoWhatsApp, HistorialModelo, PorRevisarWA, Inmueble, Lead, MensajeVisible, NotaLead, Operacion, PropuestaCruce, Visita, Solicitud } from "./tipos.js";

/** Avisa de cambios para refrescar los paneles en vivo (SSE). */
export const bus = new EventEmitter();
bus.setMaxListeners(1000);

export function normalizarTelefono(t: string) {
  const d = t.replace(/[^\d]/g, "");
  return d.length === 9 ? "34" + d : d;
}

const COLUMNAS_LEAD: Record<string, string> = {
  nombre: "nombre",
  telefono: "telefono",
  email: "email",
  canal: "canal",
  origen: "origen",
  inmuebleRef: "inmueble_ref",
  estado: "estado",
  temperatura: "temperatura",
  cualificacion: "cualificacion",
  busquedas: "busquedas",
  notas: "notas",
  comercialId: "comercial_id",
  asuntoEmail: "asunto_email",
  telegramChatId: "telegram_chat_id",
  messengerId: "messenger_id",
  instagramId: "instagram_id",
  seguimientosEnviados: "seguimientos_enviados",
  primeraRespuestaEn: "primera_respuesta_en",
  ultimoMensajeLeadEn: "ultimo_mensaje_lead_en",
  ultimoMensajeAgenteEn: "ultimo_mensaje_agente_en",
  borrador: "borrador",
  borradorEn: "borrador_en",
  pausaHasta: "pausa_hasta",
};

function filaALead(f: any, mensajes: MensajeVisible[] = []): Lead {
  return {
    id: f.id,
    nombre: f.nombre,
    telefono: f.telefono,
    email: f.email,
    telegramChatId: f.telegram_chat_id,
    messengerId: f.messenger_id ?? null,
    instagramId: f.instagram_id ?? null,
    canal: f.canal,
    origen: f.origen,
    inmuebleRef: f.inmueble_ref,
    estado: f.estado,
    temperatura: f.temperatura,
    cualificacion: f.cualificacion ?? {},
    ...(f.busquedas?.length ? { busquedas: f.busquedas } : {}),
    notas: f.notas,
    comercialId: f.comercial_id,
    ...(f.prueba ? { prueba: true } : {}),
    asuntoEmail: f.asunto_email,
    seguimientosEnviados: f.seguimientos_enviados,
    creadoEn: f.creado_en,
    primeraRespuestaEn: f.primera_respuesta_en,
    ultimoMensajeLeadEn: f.ultimo_mensaje_lead_en,
    ultimoMensajeAgenteEn: f.ultimo_mensaje_agente_en,
    ...(f.borrador ? { borrador: f.borrador, borradorEn: f.borrador_en } : {}),
    ...(f.pausa_hasta ? { pausaHasta: f.pausa_hasta } : {}),
    mensajes,
  };
}

const soloFecha = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
/** Contacto tal como sale en la pestaña Clientes: la ficha sin la conversación y lo que tiene asociado. */
export type Cliente = Omit<Lead, "mensajes"> & {
  ultimaActividad: string;
  cuenta: { mensajes: number; visitas: number; notas: number; archivos: number; operaciones: number };
};

const filaAContactoWA = (f: any): ContactoWhatsApp => ({ telefono: f.telefono_norm, nombre: f.nombre ?? null, estado: f.estado, origen: f.origen });

const filaAPorRevisar = (f: any): PorRevisarWA => ({
  telefono: f.telefono_norm,
  nombre: f.nombre ?? null,
  mensajes: typeof f.mensajes === "string" ? JSON.parse(f.mensajes) : (f.mensajes ?? []),
  motivo: f.motivo,
  en: f.en,
});

const filaAOperacion = (f: any): Operacion => ({
  id: f.id,
  ref: f.ref,
  tipo: f.tipo,
  leadId: f.lead_id,
  captadorId: f.captador_id,
  vendedorId: f.vendedor_id,
  precio: f.precio === null || f.precio === undefined ? null : Number(f.precio),
  fecha: f.fecha_txt ?? soloFecha(f.fecha),
  notas: f.notas,
  creadaEn: f.creada_en instanceof Date ? f.creada_en.toISOString() : f.creada_en,
});

const filaAMensaje = (f: any): MensajeVisible => ({
  id: f.id,
  de: f.de,
  canal: f.canal,
  texto: f.texto,
  en: f.en,
  asunto: f.asunto,
  plantilla: f.plantilla,
  ...(f.adjuntos ? { adjuntos: f.adjuntos } : {}),
  ...(f.error ? { error: f.error } : {}),
});
const isoONull = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
const filaAPropuesta = (f: any): PropuestaCruce => ({
  id: f.id,
  leadId: f.lead_id,
  ref: f.ref,
  motivo: f.motivo,
  puntos: Number(f.puntos),
  razones: f.razones ?? [],
  precio: f.precio == null ? null : Number(f.precio),
  estado: f.estado,
  creadaEn: isoONull(f.creada_en)!,
  resueltaEn: isoONull(f.resuelta_en),
  resueltaPor: f.resuelta_por ?? null,
});

/** Compara dos valores de columna sin fijarse en el orden de las claves (jsonb las reordena) ni en el formato de fecha. */
function mismoValor(a: unknown, b: unknown): boolean {
  const estable = (v: unknown): unknown =>
    v instanceof Date ? v.toISOString()
    : Array.isArray(v) ? v.map(estable)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, estable((v as Record<string, unknown>)[k])]))
    : typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString()
    : v ?? null;
  return JSON.stringify(estable(a)) === JSON.stringify(estable(b));
}

/** Fotos por inmueble como máximo. */
export const MAX_FOTOS_INMUEBLE = 24;
export const filaAVisita = (f: any): Visita => ({ id: f.id, leadId: f.lead_id, ref: f.ref, comercialId: f.comercial_id, inicio: f.inicio, fin: f.fin, estado: f.estado, resultado: f.resultado ?? null, opinion: f.opinion ?? null, interes: f.interes ?? null, creadaEn: f.creada_en });
const filaANota = (f: any): NotaLead => ({
  id: f.id,
  leadId: f.lead_id,
  autorId: f.autor_id,
  autor: f.autor,
  texto: f.texto,
  en: f.en instanceof Date ? f.en.toISOString() : f.en,
});
const filaAAviso = (f: any): Aviso => ({ id: f.id, leadId: f.lead_id, comercialId: f.comercial_id, tipo: f.tipo, urgencia: f.urgencia, texto: f.texto, en: f.en });
export const filaAComercial = (f: any): Comercial => ({
  id: f.id,
  nombre: f.nombre,
  email: f.email,
  telefono: f.telefono,
  zonas: f.zonas ?? [],
  activo: f.activo,
  calendario: f.calendario_url ? { revisado: f.calendario_revisado ? new Date(f.calendario_revisado).toISOString() : null, error: f.calendario_error ?? null } : null,
});

/**
 * Acceso a los datos de UNA agencia. Todas las consultas filtran por agencia_id:
 * es la frontera que separa a los clientes entre sí.
 */
export class Repo {
  reloj: () => Date = () => new Date();
  /** Se llama con cada aviso nuevo (el motor lo usa para mandar el email al comercial). */
  alAviso?: (a: Aviso) => void;

  constructor(
    private db: Db,
    readonly agenciaId: string,
  ) {}

  private ahora() {
    return this.reloj().toISOString();
  }

  /** Suma una llamada al modelo al consumo del mes de esta agencia. */
  async registrarConsumo(modelo: string, u: UsoModelo | null | undefined) {
    if (!u) return;
    await this.db.query(
      `insert into consumo_ia (agencia_id, mes, modelo, llamadas, entrada, salida, cache_lectura, cache_escritura)
       values ($1, $2, $3, 1, $4, $5, $6, $7)
       on conflict (agencia_id, mes, modelo) do update set
         llamadas = consumo_ia.llamadas + 1,
         entrada = consumo_ia.entrada + excluded.entrada,
         salida = consumo_ia.salida + excluded.salida,
         cache_lectura = consumo_ia.cache_lectura + excluded.cache_lectura,
         cache_escritura = consumo_ia.cache_escritura + excluded.cache_escritura`,
      [this.agenciaId, this.ahora().slice(0, 7), modelo, u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0],
    );
  }

  private avisar(evento: string) {
    bus.emit("cambio", { agenciaId: this.agenciaId, evento });
  }

  // ----- Agenda del WhatsApp compartido -----

  /** Cómo está clasificado ese número en la agenda del WhatsApp, o undefined si no está. */
  async contactoWhatsApp(telefono: string): Promise<ContactoWhatsApp | undefined> {
    const [f] = await this.db.query("select * from contactos_whatsapp where agencia_id = $1 and telefono_norm = $2", [this.agenciaId, normalizarTelefono(telefono)]);
    return f ? filaAContactoWA(f) : undefined;
  }

  async contactosWhatsApp(): Promise<ContactoWhatsApp[]> {
    const filas = await this.db.query("select * from contactos_whatsapp where agencia_id = $1 order by estado, lower(coalesce(nombre, '')), telefono_norm", [this.agenciaId]);
    return filas.map(filaAContactoWA);
  }

  async contarContactosPendientes(): Promise<number> {
    const [f] = await this.db.query("select count(*)::int as n from contactos_whatsapp where agencia_id = $1 and estado = 'pendiente'", [this.agenciaId]);
    return Number(f?.n ?? 0);
  }

  /**
   * Un contacto de la agenda del móvil (sincronización de Meta). Si ya está clasificado solo se
   * actualiza el nombre; si es nuevo y ya es contacto del CRM, queda como cliente; si no, pendiente.
   * Al borrarlo de la agenda se olvida solo si aún no estaba clasificado.
   */
  async contactoDeAgenda(d: { telefono: string; nombre?: string | null; accion: "add" | "remove" }) {
    const tel = normalizarTelefono(d.telefono);
    if (!tel) return;
    if (d.accion === "remove") {
      await this.db.query("delete from contactos_whatsapp where agencia_id = $1 and telefono_norm = $2 and estado = 'pendiente'", [this.agenciaId, tel]);
    } else {
      const lead = await this.buscarLead({ telefono: tel }, { incluirDescartados: true });
      await this.db.query(
        `insert into contactos_whatsapp (agencia_id, telefono_norm, nombre, estado, origen, creado_en) values ($1, $2, $3, $4, 'agenda', $5)
         on conflict (agencia_id, telefono_norm) do update set nombre = coalesce(excluded.nombre, contactos_whatsapp.nombre)`,
        [this.agenciaId, tel, d.nombre?.trim() || null, lead ? "cliente" : "pendiente", this.ahora()],
      );
    }
    this.avisar("contactos-whatsapp");
  }

  /** Marca números como personales o como clientes (alta manual o revisión de la agenda). */
  async clasificarContactosWhatsApp(lista: { telefono: string; nombre?: string | null }[], estado: "personal" | "cliente", origen: "manual" | "conversacion" = "manual") {
    for (const c of lista) {
      const tel = normalizarTelefono(c.telefono);
      if (!tel) continue;
      await this.db.query(
        `insert into contactos_whatsapp (agencia_id, telefono_norm, nombre, estado, origen, creado_en) values ($1, $2, $3, $4, $5, $6)
         on conflict (agencia_id, telefono_norm) do update set estado = excluded.estado, nombre = coalesce(excluded.nombre, contactos_whatsapp.nombre)`,
        [this.agenciaId, tel, c.nombre?.trim() || null, estado, origen, this.ahora()],
      );
    }
    this.avisar("contactos-whatsapp");
  }

  /** Quita un número de la agenda: deja de ser personal y vuelve a tratarse como cualquier desconocido. */
  async quitarContactoWhatsApp(telefono: string) {
    const r = await this.db.query("delete from contactos_whatsapp where agencia_id = $1 and telefono_norm = $2 returning telefono_norm", [this.agenciaId, normalizarTelefono(telefono)]);
    if (r.length) this.avisar("contactos-whatsapp");
    return r.length > 0;
  }

  // ----- WhatsApp compartido: números por revisar -----

  async porRevisar(telefono: string): Promise<PorRevisarWA | undefined> {
    const [f] = await this.db.query("select * from whatsapp_por_revisar where agencia_id = $1 and telefono_norm = $2", [this.agenciaId, normalizarTelefono(telefono)]);
    return f ? filaAPorRevisar(f) : undefined;
  }

  async listaPorRevisar(): Promise<PorRevisarWA[]> {
    return (await this.db.query("select * from whatsapp_por_revisar where agencia_id = $1 order by en desc", [this.agenciaId])).map(filaAPorRevisar);
  }

  /** Apunta (o añade a) un número por revisar. Guarda como mucho los 20 primeros mensajes. */
  async anotarPorRevisar(d: { telefono: string; nombre?: string | null; textos: string[]; motivo: PorRevisarWA["motivo"] }) {
    const nuevos = d.textos.map((texto) => ({ texto: texto.slice(0, 2000), en: this.ahora() }));
    await this.db.query(
      `insert into whatsapp_por_revisar (agencia_id, telefono_norm, nombre, mensajes, motivo, en) values ($1, $2, $3, $4::jsonb, $5, $6)
       on conflict (agencia_id, telefono_norm) do update set
         nombre = coalesce(whatsapp_por_revisar.nombre, excluded.nombre),
         mensajes = (select coalesce(jsonb_agg(x), '[]'::jsonb) from (select x from jsonb_array_elements(whatsapp_por_revisar.mensajes || excluded.mensajes) x limit 20) t)`,
      [this.agenciaId, normalizarTelefono(d.telefono), d.nombre?.trim() || null, JSON.stringify(nuevos.slice(0, 20)), d.motivo, this.ahora()],
    );
    this.avisar("contactos-whatsapp");
  }

  async quitarPorRevisar(telefono: string): Promise<PorRevisarWA | undefined> {
    const [f] = await this.db.query("delete from whatsapp_por_revisar where agencia_id = $1 and telefono_norm = $2 returning *", [this.agenciaId, normalizarTelefono(telefono)]);
    if (f) this.avisar("contactos-whatsapp");
    return f ? filaAPorRevisar(f) : undefined;
  }

  async contarPorRevisar(): Promise<number> {
    const [f] = await this.db.query("select count(*)::int as n from whatsapp_por_revisar where agencia_id = $1", [this.agenciaId]);
    return Number(f?.n ?? 0);
  }

  // ----- Cartera y equipo -----

  async inmuebles(): Promise<Inmueble[]> {
    const [filas, fotos] = await Promise.all([
      this.db.query("select ref, datos from inmuebles where agencia_id = $1 order by ref", [this.agenciaId]),
      this.db.query("select id, ref from fotos_inmueble where agencia_id = $1 order by ref, orden, creada_en", [this.agenciaId]),
    ]);
    const porRef = new Map<string, string[]>();
    for (const f of fotos) porRef.set(f.ref, [...(porRef.get(f.ref) ?? []), f.id]);
    return filas.map((f) => {
      const { fotos: _viejas, ...datos } = f.datos;
      return { ...datos, ref: f.ref, fotos: porRef.get(f.ref) ?? [] };
    });
  }

  async guardarInmueble(entrada: Inmueble) {
    const { fotos: _fotos, historialPrecios: _h, ...i } = entrada; // las fotos van en su tabla y el historial lo lleva el servidor
    const [previo] = await this.db.query("select datos, actualizado_en from inmuebles where agencia_id = $1 and ref = $2", [this.agenciaId, i.ref]);
    const antes = previo?.datos as Inmueble | undefined;
    const historial = [...(antes?.historialPrecios ?? (antes ? [{ precio: antes.precio, fecha: new Date(previo.actualizado_en).toISOString() }] : []))];
    if (!antes || antes.precio !== i.precio) historial.push({ precio: i.precio, fecha: this.ahora() });
    Object.assign(i, { historialPrecios: historial.slice(-20) });
    // Quien no manda la ficha (un CSV, por ejemplo) no la borra; para vaciarla se manda una ficha vacía
    if (i.ficha === undefined && antes?.ficha) i.ficha = antes.ficha;
    if (i.ficha && !Object.keys(i.ficha).length) delete i.ficha;
    if (i.privado === undefined && antes?.privado) i.privado = antes.privado;
    if (i.privado && !Object.keys(i.privado).length) delete i.privado;
    await this.db.query(
      `insert into inmuebles (id, agencia_id, ref, datos) values ($1, $2, $3, $4::jsonb)
       on conflict (agencia_id, ref) do update set datos = excluded.datos, actualizado_en = now()`,
      [randomUUID(), this.agenciaId, i.ref, JSON.stringify(i)],
    );
    this.avisar("inmueble");
  }

  async borrarInmueble(ref: string) {
    await this.db.query("delete from inmuebles where agencia_id = $1 and ref = $2", [this.agenciaId, ref]);
    await this.db.query("delete from fotos_inmueble where agencia_id = $1 and ref = $2", [this.agenciaId, ref]);
    await this.db.query("delete from propuestas_cruce where agencia_id = $1 and ref = $2 and estado = 'pendiente'", [this.agenciaId, ref]);
    this.avisar("inmueble");
  }

  // ----- Fotos de los inmuebles -----

  async anadirFoto(ref: string, foto: { tipo: string; datos: Buffer }): Promise<string | { error: string }> {
    const [n] = await this.db.query("select count(*)::int as n, coalesce(max(orden), -1)::int as ultimo from fotos_inmueble where agencia_id = $1 and ref = $2", [this.agenciaId, ref]);
    if (n.n >= MAX_FOTOS_INMUEBLE) return { error: `Como mucho ${MAX_FOTOS_INMUEBLE} fotos por inmueble` };
    const id = randomUUID();
    await this.db.query("insert into fotos_inmueble (id, agencia_id, ref, orden, tipo, datos, creada_en) values ($1, $2, $3, $4, $5, $6, $7)", [
      id, this.agenciaId, ref, n.ultimo + 1, foto.tipo, foto.datos, this.ahora(),
    ]);
    this.avisar("inmueble");
    return id;
  }

  async borrarFoto(ref: string, id: string): Promise<boolean> {
    const r = await this.db.query("delete from fotos_inmueble where agencia_id = $1 and ref = $2 and id = $3 returning id", [this.agenciaId, ref, id]);
    if (r.length) this.avisar("inmueble");
    return r.length > 0;
  }

  /** Pone las fotos en el orden dado (las que no aparezcan van al final). */
  async ordenarFotos(ref: string, ids: string[]) {
    const actuales: string[] = (await this.db.query("select id from fotos_inmueble where agencia_id = $1 and ref = $2 order by orden, creada_en", [this.agenciaId, ref])).map((f) => f.id);
    const orden = [...ids.filter((id) => actuales.includes(id)), ...actuales.filter((id) => !ids.includes(id))];
    for (const [n, id] of orden.entries()) {
      await this.db.query("update fotos_inmueble set orden = $3 where agencia_id = $1 and id = $2", [this.agenciaId, id, n]);
    }
    this.avisar("inmueble");
    return orden;
  }

  // ----- Cruce de la cartera con los contactos -----

  /** Crea la propuesta si no existía ya la misma (mismo contacto, piso, motivo y precio). Devuelve null si ya estaba. */
  async crearPropuesta(p: Pick<PropuestaCruce, "leadId" | "ref" | "motivo" | "puntos" | "razones" | "precio">): Promise<PropuestaCruce | null> {
    const id = randomUUID();
    const [f] = await this.db.query(
      `insert into propuestas_cruce (id, agencia_id, lead_id, ref, motivo, puntos, razones, precio, creada_en)
       select $1, $2, l.id, $4, $5, $6, $7::jsonb, $8, $9 from leads l where l.agencia_id = $2 and l.id = $3
       on conflict (agencia_id, lead_id, ref, motivo, precio) do update
         set estado = 'pendiente', resuelta_en = null, resuelta_por = null, creada_en = excluded.creada_en
         where propuestas_cruce.estado = 'descartada' and excluded.motivo = 'manual'
       returning *`,
      [id, this.agenciaId, p.leadId, p.ref, p.motivo, p.puntos, JSON.stringify(p.razones), p.precio, this.ahora()],
    );
    if (f) this.avisar("propuesta");
    return f ? filaAPropuesta(f) : null;
  }

  async propuestas(estado?: PropuestaCruce["estado"]): Promise<PropuestaCruce[]> {
    const filas = await this.db.query(
      `select * from propuestas_cruce where agencia_id = $1 ${estado ? "and estado = $2" : ""} order by creada_en desc limit 300`,
      estado ? [this.agenciaId, estado] : [this.agenciaId],
    );
    return filas.map(filaAPropuesta);
  }

  async propuesta(id: string): Promise<PropuestaCruce | undefined> {
    const [f] = await this.db.query("select * from propuestas_cruce where agencia_id = $1 and id = $2", [this.agenciaId, id]);
    return f ? filaAPropuesta(f) : undefined;
  }

  /** Lo que ya se le ha propuesto (o descartado) a cada contacto: para no repetir. */
  async yaPropuestos(): Promise<Set<string>> {
    const filas = await this.db.query("select lead_id, ref from propuestas_cruce where agencia_id = $1 and estado <> 'descartada'", [this.agenciaId]);
    return new Set(filas.map((f) => `${f.lead_id}|${f.ref}`));
  }

  async resolverPropuesta(id: string, estado: "enviada" | "descartada", quien: string): Promise<boolean> {
    const r = await this.db.query(
      "update propuestas_cruce set estado = $3, resuelta_en = $4, resuelta_por = $5 where agencia_id = $1 and id = $2 and estado = 'pendiente' returning id",
      [this.agenciaId, id, estado, this.ahora(), quien],
    );
    if (r.length) this.avisar("propuesta");
    return r.length > 0;
  }

  async comerciales(soloActivos = false): Promise<Comercial[]> {
    const filas = await this.db.query(
      `select * from comerciales where agencia_id = $1 ${soloActivos ? "and activo" : ""} order by nombre`,
      [this.agenciaId],
    );
    return filas.map(filaAComercial);
  }

  async guardarComercial(c: Omit<Comercial, "id"> & { id?: string }) {
    const id = c.id ?? randomUUID();
    await this.db.query(
      `insert into comerciales (id, agencia_id, nombre, email, telefono, zonas, activo) values ($1, $2, $3, $4, $5, $6::jsonb, $7)
       on conflict (id) do update set nombre = excluded.nombre, email = excluded.email, telefono = excluded.telefono, zonas = excluded.zonas, activo = excluded.activo
       where comerciales.agencia_id = excluded.agencia_id`,
      [id, this.agenciaId, c.nombre, c.email, c.telefono, JSON.stringify(c.zonas), c.activo],
    );
    this.avisar("comercial");
    return id;
  }

  /** Conecta (o quita, con null) el calendario externo de un comercial. La URL va cifrada. */
  async guardarCalendarioExterno(comercialId: string, url: string | null) {
    const r = await this.db.query(
      "update comerciales set calendario_url = $3, calendario_ocupado = null, calendario_revisado = null, calendario_error = null where agencia_id = $1 and id = $2 returning id",
      [this.agenciaId, comercialId, url ? cifrar(url) : null],
    );
    this.avisar("comercial");
    return r.length > 0;
  }

  async calendariosExternos(): Promise<{ comercialId: string; url: string; revisado: Date | null }[]> {
    const filas = await this.db.query("select id, calendario_url, calendario_revisado from comerciales where agencia_id = $1 and calendario_url is not null", [this.agenciaId]);
    return filas.map((f) => ({ comercialId: f.id, url: descifrar(f.calendario_url), revisado: f.calendario_revisado ? new Date(f.calendario_revisado) : null }));
  }

  async anotarCalendarioExterno(comercialId: string, d: { franjas?: { inicio: string; fin: string }[]; error: string | null }) {
    await this.db.query(
      "update comerciales set calendario_ocupado = coalesce($3::jsonb, calendario_ocupado), calendario_revisado = $4, calendario_error = $5 where agencia_id = $1 and id = $2 and calendario_url is not null",
      [this.agenciaId, comercialId, d.franjas ? JSON.stringify(d.franjas) : null, this.ahora(), d.error],
    );
  }

  /** Todo lo que ocupa la agenda de los comerciales: visitas agendadas y su calendario externo. */
  async ocupados(): Promise<{ comercialId: string; inicio: string; fin: string }[]> {
    const [visitas, externos] = await Promise.all([
      this.visitas(),
      this.db.query("select id, calendario_ocupado from comerciales where agencia_id = $1 and calendario_url is not null and calendario_ocupado is not null", [this.agenciaId]),
    ]);
    const res = visitas.map((v) => ({ comercialId: v.comercialId, inicio: v.inicio, fin: v.fin }));
    for (const f of externos) for (const o of f.calendario_ocupado as { inicio: string; fin: string }[]) res.push({ comercialId: f.id, inicio: o.inicio, fin: o.fin });
    return res;
  }

  // ----- Leads -----

  async leads(limite = 200): Promise<Lead[]> {
    const filas = await this.db.query(
      `select ${Object.values(COLUMNAS_LEAD).join(", ")}, id, creado_en, prueba from leads where agencia_id = $1 and not prueba order by greatest(creado_en, ultimo_mensaje_lead_en, ultimo_mensaje_agente_en) desc nulls last limit $2`,
      [this.agenciaId, limite],
    );
    if (!filas.length) return [];
    const msgs = await this.db.query(`select * from mensajes where agencia_id = $1 and lead_id = any($2::uuid[]) order by seq`, [
      this.agenciaId,
      filas.map((f) => f.id),
    ]);
    const porLead = new Map<string, MensajeVisible[]>();
    for (const m of msgs) porLead.set(m.lead_id, [...(porLead.get(m.lead_id) ?? []), filaAMensaje(m)]);
    return filas.map((f) => filaALead(f, porLead.get(f.id) ?? []));
  }

  /** Busca por nombre, teléfono, email o piso entre todos los contactos (no solo los recientes). */
  async buscarLeads(q: string, limite = 30): Promise<Lead[]> {
    const texto = `%${q.toLowerCase().replace(/[%_\\]/g, "\\$&")}%`;
    const digitos = q.replace(/\D/g, "");
    const filas = await this.db.query(
      `select id from leads where agencia_id = $1 and not prueba
         and (lower(coalesce(nombre, '')) like $2 or lower(coalesce(email, '')) like $2 or lower(coalesce(inmueble_ref, '')) like $2
              or ($3::text <> '' and telefono_norm like '%' || $3 || '%'))
       order by greatest(creado_en, ultimo_mensaje_lead_en, ultimo_mensaje_agente_en) desc nulls last limit $4`,
      [this.agenciaId, texto, digitos.length >= 3 ? digitos : "", limite],
    );
    const res: Lead[] = [];
    for (const f of filas) {
      const l = await this.lead(f.id);
      if (l) res.push(l);
    }
    return res;
  }

  /** El contacto del chat de prueba de este usuario (Configuración → Prueba el asistente). */
  async leadDePrueba(usuarioId: string): Promise<Lead | undefined> {
    const [f] = await this.db.query("select id from leads where agencia_id = $1 and prueba and origen = $2", [this.agenciaId, `prueba:${usuarioId}`]);
    return f ? this.lead(f.id) : undefined;
  }

  async lead(id: string): Promise<Lead | undefined> {
    const [f] = await this.db.query("select * from leads where agencia_id = $1 and id = $2", [this.agenciaId, id]);
    if (!f) return undefined;
    const msgs = await this.db.query("select * from mensajes where agencia_id = $1 and lead_id = $2 order by seq", [this.agenciaId, id]);
    return filaALead(f, msgs.map(filaAMensaje));
  }

  async historial(id: string): Promise<HistorialModelo> {
    const [f] = await this.db.query("select historial from leads where agencia_id = $1 and id = $2", [this.agenciaId, id]);
    return f?.historial ?? [];
  }

  /**
   * Busca el contacto por teléfono, email o chat de Telegram. Con `incluirDescartados` también
   * encuentra a quien se dio de baja o se descartó (si no hay otro activo), para retomar su ficha
   * cuando vuelve a escribir en lugar de duplicarlo.
   */
  async buscarLead(
    por: { telefono?: string | null; email?: string | null; telegramChatId?: string | null; messengerId?: string | null; instagramId?: string | null },
    opciones: { incluirDescartados?: boolean } = {},
  ): Promise<Lead | undefined> {
    const filtro = (opciones.incluirDescartados ? "" : "and estado <> 'descartado'") + " and not prueba";
    const orden = "order by (estado = 'descartado'), creado_en desc limit 1";
    if (por.telegramChatId) {
      const [t] = await this.db.query(`select id from leads where agencia_id = $1 and telegram_chat_id = $2 ${filtro} ${orden}`, [this.agenciaId, por.telegramChatId]);
      if (t) return this.lead(t.id);
    }
    for (const [col, valor] of [["messenger_id", por.messengerId], ["instagram_id", por.instagramId]] as const) {
      if (!valor) continue;
      const [t] = await this.db.query(`select id from leads where agencia_id = $1 and ${col} = $2 ${filtro} ${orden}`, [this.agenciaId, valor]);
      if (t) return this.lead(t.id);
    }
    const tel = por.telefono ? normalizarTelefono(por.telefono) : null;
    const email = por.email?.toLowerCase() ?? null;
    if (!tel && !email) return undefined;
    const [f] = await this.db.query(
      `select id from leads where agencia_id = $1 ${filtro}
       and (($2::text is not null and telefono_norm = $2) or ($3::text is not null and lower(email) = $3))
       ${orden}`,
      [this.agenciaId, tel, email],
    );
    return f ? this.lead(f.id) : undefined;
  }

  async crearLead(d: Partial<Lead> & Pick<Lead, "canal" | "origen">): Promise<Lead> {
    const id = randomUUID();
    await this.db.query(
      `insert into leads (id, agencia_id, nombre, telefono, telefono_norm, email, canal, origen, inmueble_ref, comercial_id, asunto_email, creado_en, telegram_chat_id, asignado_en, prueba, messenger_id, instagram_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [id, this.agenciaId, d.nombre ?? null, d.telefono ?? null, d.telefono ? normalizarTelefono(d.telefono) : null, d.email ?? null, d.canal, d.origen, d.inmuebleRef ?? null, d.comercialId ?? null, d.asuntoEmail ?? null, this.ahora(), d.telegramChatId ?? null, d.comercialId ? this.ahora() : null, d.prueba ?? false, d.messengerId ?? null, d.instagramId ?? null],
    );
    this.avisar("lead");
    return (await this.lead(id))!;
  }

  async actualizarLead(id: string, cambios: Partial<Lead>) {
    const sets: string[] = [];
    const vals: unknown[] = [this.agenciaId, id];
    for (const [k, v] of Object.entries(cambios)) {
      const col = COLUMNAS_LEAD[k];
      if (!col || v === undefined) continue;
      const json = col === "cualificacion" || col === "busquedas";
      vals.push(json ? JSON.stringify(v) : v);
      sets.push(`${col} = $${vals.length}${json ? "::jsonb" : ""}`);
      if (col === "telefono") {
        vals.push(v ? normalizarTelefono(String(v)) : null);
        sets.push(`telefono_norm = $${vals.length}`);
      }
      if (col === "comercial_id") {
        // Fecha de asignación: solo cambia si cambia el comercial
        vals.push(this.ahora());
        sets.push(`asignado_en = case when comercial_id is distinct from $${vals.length - 1}::uuid then $${vals.length}::timestamptz else asignado_en end`);
      }
    }
    if (sets.length) {
      await this.db.query(`update leads set ${sets.join(", ")} where agencia_id = $1 and id = $2`, vals);
      this.avisar("lead");
    }
    return (await this.lead(id))!;
  }

  /** Contactos asignados a cada comercial desde una fecha, y la última asignación (para repartir por turnos). */
  async asignaciones(desde: Date): Promise<Map<string, { n: number; ultima: string }>> {
    const filas = await this.db.query(
      "select comercial_id, count(*)::int as n, max(asignado_en) as ultima from leads where agencia_id = $1 and not prueba and comercial_id is not null and asignado_en >= $2 group by comercial_id",
      [this.agenciaId, desde.toISOString()],
    );
    return new Map(filas.map((f) => [f.comercial_id, { n: Number(f.n), ultima: new Date(f.ultima).toISOString() }]));
  }

  /** Contactos asignados entre dos instantes, por comercial (informe mensual). */
  async asignadosEntre(desde: Date, hasta: Date): Promise<Map<string, number>> {
    const filas = await this.db.query(
      "select comercial_id, count(*)::int as n from leads where agencia_id = $1 and not prueba and comercial_id is not null and asignado_en >= $2 and asignado_en < $3 group by comercial_id",
      [this.agenciaId, desde.toISOString(), hasta.toISOString()],
    );
    return new Map(filas.map((f) => [f.comercial_id, Number(f.n)]));
  }

  // ----- Métricas (pestaña Métricas) -----

  /**
   * Contactos que entraron entre dos instantes, con su primer mensaje y la primera respuesta que
   * recibieron después (del asistente o del equipo). Sin los del chat de prueba.
   */
  async contactosParaMetricas(desde: Date, hasta: Date) {
    const filas = await this.db.query(
      `select l.id, l.canal, l.origen, l.estado, l.temperatura, l.creado_en,
              (l.cualificacion <> '{}'::jsonb) as con_cualificacion,
              p.en as primer_mensaje, r.en as respuesta_en, r.de as respuesta_de
         from leads l
         left join lateral (select en from mensajes m where m.lead_id = l.id and m.de = 'lead' order by seq limit 1) p on true
         left join lateral (select en, de from mensajes m where m.lead_id = l.id and m.de in ('agente', 'comercial') and p.en is not null and m.en >= p.en order by seq limit 1) r on true
        where l.agencia_id = $1 and not l.prueba and l.creado_en >= $2 and l.creado_en < $3`,
      [this.agenciaId, desde.toISOString(), hasta.toISOString()],
    );
    const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
    return filas.map((f) => ({
      id: f.id as string,
      canal: f.canal as string,
      origen: f.origen as string,
      estado: f.estado as string,
      temperatura: (f.temperatura as string | null) ?? null,
      creadoEn: iso(f.creado_en)!,
      conCualificacion: Boolean(f.con_cualificacion),
      primerMensaje: iso(f.primer_mensaje),
      respuestaEn: iso(f.respuesta_en),
      respuestaDe: (f.respuesta_de as "agente" | "comercial" | null) ?? null,
    }));
  }

  /** Mensajes enviados a clientes entre dos instantes (quién y cuándo), sin el chat de prueba. */
  async mensajesSalientes(desde: Date, hasta: Date): Promise<{ de: "agente" | "comercial"; en: string }[]> {
    const filas = await this.db.query(
      `select m.de, m.en from mensajes m join leads l on l.id = m.lead_id
        where m.agencia_id = $1 and not l.prueba and m.de in ('agente', 'comercial') and m.en >= $2 and m.en < $3`,
      [this.agenciaId, desde.toISOString(), hasta.toISOString()],
    );
    return filas.map((f) => ({ de: f.de, en: new Date(f.en).toISOString() }));
  }

  /** Contactos nuevos por mes local (AAAA-MM) desde un instante, para la evolución. */
  async contactosPorMes(desde: Date, zona: string): Promise<Map<string, number>> {
    const filas = await this.db.query(
      `select to_char(creado_en at time zone $3, 'YYYY-MM') as mes, count(*)::int as n from leads
        where agencia_id = $1 and not prueba and creado_en >= $2 group by 1`,
      [this.agenciaId, desde.toISOString(), zona],
    );
    return new Map(filas.map((f) => [f.mes as string, Number(f.n)]));
  }

  // ----- Operaciones (cierres) -----

  async operaciones(desde?: string, hasta?: string): Promise<Operacion[]> {
    const filas = await this.db.query(
      "select *, fecha::text as fecha_txt from operaciones where agencia_id = $1 and ($2::date is null or fecha >= $2::date) and ($3::date is null or fecha <= $3::date) order by fecha desc, creada_en desc",
      [this.agenciaId, desde ?? null, hasta ?? null],
    );
    return filas.map(filaAOperacion);
  }

  async crearOperacion(o: Omit<Operacion, "id" | "creadaEn">): Promise<Operacion> {
    const id = randomUUID();
    await this.db.query(
      "insert into operaciones (id, agencia_id, ref, tipo, lead_id, captador_id, vendedor_id, precio, fecha, notas, creada_en) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
      [id, this.agenciaId, o.ref, o.tipo, o.leadId, o.captadorId, o.vendedorId, o.precio, o.fecha, o.notas, this.ahora()],
    );
    const [f] = await this.db.query("select *, fecha::text as fecha_txt from operaciones where id = $1", [id]);
    return filaAOperacion(f);
  }

  async quitarOperacion(id: string) {
    const filas = await this.db.query("DELETE FROM operaciones WHERE agencia_id = $1 AND id = $2 RETURNING id", [this.agenciaId, id]);
    return filas.length > 0;
  }

  async anadirMensaje(leadId: string, m: Omit<MensajeVisible, "id" | "en">) {
    const msg: MensajeVisible = { id: randomUUID(), en: this.ahora(), ...m };
    await this.db.query(
      "insert into mensajes (id, agencia_id, lead_id, de, canal, texto, asunto, plantilla, en, adjuntos, id_externo) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)",
      [msg.id, this.agenciaId, leadId, msg.de, msg.canal, msg.texto, msg.asunto ?? null, msg.plantilla ?? null, msg.en, msg.adjuntos?.length ? JSON.stringify(msg.adjuntos) : null, msg.idExterno ?? null],
    );
    if (m.de === "lead") {
      await this.db.query("update leads set ultimo_mensaje_lead_en = $3 where agencia_id = $1 and id = $2", [this.agenciaId, leadId, msg.en]);
    } else if (m.de === "agente" || m.de === "comercial") {
      await this.db.query(
        "update leads set ultimo_mensaje_agente_en = $3, primera_respuesta_en = coalesce(primera_respuesta_en, $3) where agencia_id = $1 and id = $2",
        [this.agenciaId, leadId, msg.en],
      );
    }
    this.avisar("mensaje");
    return msg;
  }

  /** Guarda una foto o documento que ha mandado el contacto. */
  async guardarArchivo(leadId: string, a: { tipo: string; nombre?: string | null; datos: Buffer }) {
    const id = randomUUID();
    await this.db.query("insert into archivos_lead (id, agencia_id, lead_id, tipo, nombre, datos, en) values ($1, $2, $3, $4, $5, $6, $7)", [
      id, this.agenciaId, leadId, a.tipo, a.nombre ?? null, a.datos, this.ahora(),
    ]);
    return id;
  }

  async archivo(id: string): Promise<{ tipo: string; nombre: string | null; datos: Buffer } | undefined> {
    const [f] = await this.db.query("select tipo, nombre, datos from archivos_lead where agencia_id = $1 and id = $2", [this.agenciaId, id]);
    return f ? { tipo: f.tipo, nombre: f.nombre, datos: Buffer.from(f.datos) } : undefined;
  }

  /** WhatsApp avisa de que un mensaje enviado no se entregó. Devuelve el mensaje marcado, si es de esta agencia. */
  async marcarNoEntregado(idExterno: string, error: string): Promise<{ leadId: string; texto: string } | undefined> {
    const [f] = await this.db.query(
      "update mensajes set error = $3 where agencia_id = $1 and id_externo = $2 and error is null returning lead_id, texto",
      [this.agenciaId, idExterno, error],
    );
    if (!f) return undefined;
    this.avisar("mensaje");
    return { leadId: f.lead_id, texto: f.texto };
  }

  /** El historial del modelo solo crece por el final: nunca se reescribe. */
  async anadirHistorial(leadId: string, ...mensajes: HistorialModelo) {
    await this.db.query("update leads set historial = historial || $3::jsonb where agencia_id = $1 and id = $2", [
      this.agenciaId,
      leadId,
      JSON.stringify(mensajes),
    ]);
  }

  // ----- Visitas y avisos -----

  async visitas(): Promise<Visita[]> {
    const filas = await this.db.query("select * from visitas where agencia_id = $1 and estado = 'agendada' order by inicio", [this.agenciaId]);
    return filas.map(filaAVisita);
  }

  async crearVisita(v: Omit<Visita, "id" | "estado" | "creadaEn">): Promise<Visita> {
    const id = randomUUID();
    await this.db.query(
      "insert into visitas (id, agencia_id, lead_id, ref, comercial_id, inicio, fin, creada_en) values ($1, $2, $3, $4, $5, $6, $7, $8)",
      [id, this.agenciaId, v.leadId, v.ref, v.comercialId, v.inicio, v.fin, this.ahora()],
    );
    this.avisar("visita");
    const [f] = await this.db.query("select * from visitas where id = $1", [id]);
    return filaAVisita(f);
  }

  /** Cancela una visita y libera el hueco. Devuelve la visita o null si no es de esta agencia. */
  async cancelarVisita(id: string): Promise<Visita | null> {
    const [f] = await this.db.query(
      "update visitas set estado = 'cancelada' where agencia_id = $1 and id = $2 and estado = 'agendada' returning *",
      [this.agenciaId, id],
    );
    if (!f) return null;
    const v = filaAVisita(f);
    const [otra] = await this.db.query("select 1 from visitas where agencia_id = $1 and lead_id = $2 and estado = 'agendada' limit 1", [this.agenciaId, v.leadId]);
    if (!otra) await this.db.query("update leads set estado = 'cualificado' where agencia_id = $1 and id = $2 and estado = 'visita_agendada'", [this.agenciaId, v.leadId]);
    this.avisar("visita");
    return v;
  }

  /** Visitas que necesitan recordatorio: empiezan dentro de `horas`, no se ha enviado y se agendaron antes de esa ventana. */
  /**
   * Visitas que acabaron hace más de `horas` y de las que aún no se ha preguntado. Solo las de las
   * últimas 48 h: no se pregunta por visitas antiguas. Las marcadas «No vino» no cuentan.
   */
  async visitasParaOpinion(ahora: Date, horas: number): Promise<Visita[]> {
    const filas = await this.db.query(
      `select v.* from visitas v join leads l on l.id = v.lead_id
       where v.agencia_id = $1 and v.estado = 'agendada' and v.opinion_pedida_en is null and v.opinion is null and v.ref <> 'VALORACION'
         and coalesce(v.resultado, 'hecha') = 'hecha'
         and v.fin <= $2 and v.fin > $3
         and l.estado not in ('descartado', 'humano')
       order by v.fin`,
      [this.agenciaId, new Date(ahora.getTime() - horas * 3_600_000).toISOString(), new Date(ahora.getTime() - 48 * 3_600_000).toISOString()],
    );
    return filas.map(filaAVisita);
  }

  async marcarOpinionPedida(id: string) {
    await this.db.query("update visitas set opinion_pedida_en = $3 where agencia_id = $1 and id = $2", [this.agenciaId, id, this.ahora()]);
  }

  /** Guarda lo que dijo el cliente; si nadie había marcado el resultado, la visita cuenta como hecha. */
  async guardarOpinion(id: string, opinion: string, interes: string) {
    const [f] = await this.db.query(
      "update visitas set opinion = $3, interes = $4, resultado = coalesce(resultado, 'hecha') where agencia_id = $1 and id = $2 returning *",
      [this.agenciaId, id, opinion, interes],
    );
    this.avisar("visita");
    return f ? filaAVisita(f) : null;
  }

  async visitasParaRecordar(ahora: Date, horas: number): Promise<Visita[]> {
    const limite = new Date(ahora.getTime() + horas * 3_600_000).toISOString();
    const filas = await this.db.query(
      `select v.* from visitas v join leads l on l.id = v.lead_id
       where v.agencia_id = $1 and v.estado = 'agendada' and v.recordatorio_en is null
         and v.inicio > $2 and v.inicio <= $3
         and v.creada_en < v.inicio - make_interval(secs => $4)
         and l.estado <> 'descartado'
       order by v.inicio`,
      [this.agenciaId, ahora.toISOString(), limite, horas * 3600],
    );
    return filas.map(filaAVisita);
  }

  async marcarRecordatorio(visitaId: string) {
    await this.db.query("update visitas set recordatorio_en = $3 where agencia_id = $1 and id = $2", [this.agenciaId, visitaId, this.ahora()]);
  }

  /**
   * Cambia el día y la hora de una visita agendada (misma duración). Falla si el comercial ya tiene
   * otra visita a esa hora. El recordatorio al cliente se vuelve a enviar para la hora nueva.
   */
  async reprogramarVisita(id: string, inicio: Date): Promise<{ antes: Visita; ahora: Visita } | { error: string } | null> {
    const [f] = await this.db.query("select * from visitas where agencia_id = $1 and id = $2 and estado = 'agendada'", [this.agenciaId, id]);
    if (!f) return null;
    const antes = filaAVisita(f);
    const duracion = Date.parse(new Date(antes.fin).toISOString()) - Date.parse(new Date(antes.inicio).toISOString());
    const fin = new Date(inicio.getTime() + duracion);
    const [choque] = await this.db.query(
      `select 1 from visitas where agencia_id = $1 and comercial_id = $2 and estado = 'agendada' and id <> $3
       and inicio < $5 and fin > $4 limit 1`,
      [this.agenciaId, antes.comercialId, id, inicio.toISOString(), fin.toISOString()],
    );
    if (choque) return { error: "El comercial ya tiene otra visita a esa hora" };
    const [g] = await this.db.query(
      "update visitas set inicio = $3, fin = $4, recordatorio_en = null, resultado = null where agencia_id = $1 and id = $2 returning *",
      [this.agenciaId, id, inicio.toISOString(), fin.toISOString()],
    );
    this.avisar("visita");
    return { antes, ahora: filaAVisita(g) };
  }

  /** El comercial marca cómo fue la visita (o lo desmarca con null). */
  async marcarResultadoVisita(id: string, resultado: "hecha" | "no_vino" | null): Promise<Visita | null> {
    const [f] = await this.db.query(
      "update visitas set resultado = $3 where agencia_id = $1 and id = $2 and estado = 'agendada' returning *",
      [this.agenciaId, id, resultado],
    );
    if (!f) return null;
    this.avisar("visita");
    return filaAVisita(f);
  }

  // ----- Notas del equipo -----

  async notas(leadId: string): Promise<NotaLead[]> {
    const filas = await this.db.query("select * from notas_lead where agencia_id = $1 and lead_id = $2 order by en desc", [this.agenciaId, leadId]);
    return filas.map(filaANota);
  }

  async crearNota(leadId: string, d: { autorId: string | null; autor: string; texto: string }): Promise<NotaLead | null> {
    const [lead] = await this.db.query("select 1 from leads where agencia_id = $1 and id = $2", [this.agenciaId, leadId]);
    if (!lead) return null;
    const id = randomUUID();
    const [f] = await this.db.query(
      "insert into notas_lead (id, agencia_id, lead_id, autor_id, autor, texto, en) values ($1, $2, $3, $4, $5, $6, $7) returning *",
      [id, this.agenciaId, leadId, d.autorId, d.autor, d.texto, this.ahora()],
    );
    this.avisar("lead");
    return filaANota(f);
  }

  /** Borra una nota. Con `soloDe`, solo si la escribió ese usuario. */
  async borrarNota(leadId: string, id: string, soloDe?: string): Promise<boolean> {
    const filas = await this.db.query(
      `delete from notas_lead where agencia_id = $1 and lead_id = $2 and id = $3 ${soloDe ? "and autor_id = $4" : ""} returning id`,
      soloDe ? [this.agenciaId, leadId, id, soloDe] : [this.agenciaId, leadId, id],
    );
    if (filas.length) this.avisar("lead");
    return filas.length > 0;
  }

  /** Cuántas notas tiene cada contacto (para enseñarlo en la lista). */
  async cuentaNotas(): Promise<Map<string, number>> {
    const filas = await this.db.query("select lead_id, count(*)::int as n from notas_lead where agencia_id = $1 group by lead_id", [this.agenciaId]);
    return new Map(filas.map((f) => [f.lead_id, Number(f.n)]));
  }

  /** URL secreta del calendario de un comercial: se crea la primera vez o al regenerarla. */
  async tokenCalendario(comercialId: string, nuevo = false): Promise<string | null> {
    const [f] = await this.db.query("select calendario_token from comerciales where agencia_id = $1 and id = $2", [this.agenciaId, comercialId]);
    if (!f) return null;
    if (f.calendario_token && !nuevo) return f.calendario_token;
    const token = randomBytes(24).toString("base64url");
    await this.db.query("update comerciales set calendario_token = $3 where agencia_id = $1 and id = $2", [this.agenciaId, comercialId, token]);
    return token;
  }

  async avisos(limite = 50): Promise<Aviso[]> {
    const filas = await this.db.query("select * from avisos where agencia_id = $1 order by en desc limit $2", [this.agenciaId, limite]);
    return filas.map(filaAAviso);
  }

  async crearAviso(a: Omit<Aviso, "id" | "en">): Promise<Aviso> {
    const aviso: Aviso = { id: randomUUID(), en: this.ahora(), ...a };
    await this.db.query(
      "insert into avisos (id, agencia_id, lead_id, comercial_id, tipo, urgencia, texto, en) values ($1, $2, $3, $4, $5, $6, $7, $8)",
      [aviso.id, this.agenciaId, aviso.leadId, aviso.comercialId ?? null, aviso.tipo, aviso.urgencia, aviso.texto, aviso.en],
    );
    this.avisar("aviso");
    this.alAviso?.(aviso);
    return aviso;
  }

  // ----- Quejas y privacidad -----

  async crearSolicitud(s: Omit<Solicitud, "id" | "estado" | "nota" | "creadaEn" | "resueltaEn">): Promise<Solicitud> {
    const id = randomUUID();
    await this.db.query(
      `insert into solicitudes (id, agencia_id, lead_id, cliente, tipo, categoria, texto, sobre_comercial_id, plazo, creada_en)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, this.agenciaId, s.leadId, s.cliente, s.tipo, s.categoria, s.texto, s.sobreComercialId, s.plazo, this.ahora()],
    );
    this.avisar("aviso");
    return (await this.solicitudes()).find((x) => x.id === id)!;
  }

  async solicitudes(soloAbiertas = false): Promise<Solicitud[]> {
    const filas = await this.db.query(
      `select *, plazo::text as plazo_txt from solicitudes where agencia_id = $1 ${soloAbiertas ? "and estado = 'abierta'" : ""}
       order by case when estado = 'abierta' then 0 else 1 end, coalesce(plazo, (creada_en + interval '1 year')::date), creada_en desc limit 300`,
      [this.agenciaId],
    );
    return filas.map((f) => ({
      id: f.id,
      leadId: f.lead_id ?? null,
      cliente: f.cliente ?? null,
      tipo: f.tipo,
      categoria: f.categoria,
      texto: f.texto,
      sobreComercialId: f.sobre_comercial_id ?? null,
      estado: f.estado,
      plazo: f.plazo_txt ?? null,
      nota: f.nota ?? null,
      creadaEn: new Date(f.creada_en).toISOString(),
      resueltaEn: f.resuelta_en ? new Date(f.resuelta_en).toISOString() : null,
    }));
  }

  async cambiarSolicitud(id: string, estado: "abierta" | "resuelta", nota: string | null) {
    const r = await this.db.query(
      "update solicitudes set estado = $3, nota = coalesce($4, nota), resuelta_en = case when $3 = 'resuelta' then $5::timestamptz else null end where agencia_id = $1 and id = $2 returning id",
      [this.agenciaId, id, estado, nota, this.ahora()],
    );
    this.avisar("aviso");
    return r.length > 0;
  }

  /** Borra contactos, conversaciones, visitas y avisos (solo agencias en modo demo). */
  async reiniciarConversaciones() {
    await this.db.query("delete from leads where agencia_id = $1", [this.agenciaId]);
    this.avisar("reinicio");
  }

  /** Leads que esperan seguimiento: el último mensaje es nuestro y siguen abiertos. */
  /** Derecho de supresión: borra el contacto con sus mensajes, visitas y avisos. */
  async borrarLead(id: string) {
    const r = await this.db.query("delete from leads where agencia_id = $1 and id = $2 returning id", [this.agenciaId, id]);
    if (r.length) this.avisar("lead");
    return r.length > 0;
  }

  /** Borra varios contactos de golpe (pestaña Clientes). Devuelve los ids que se han borrado. */
  async borrarLeads(ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const r = await this.db.query("delete from leads where agencia_id = $1 and id = any($2::uuid[]) and not prueba returning id", [this.agenciaId, ids]);
    if (r.length) this.avisar("lead");
    return r.map((f) => f.id);
  }

  // ----- Ficha única: el mismo cliente por varios canales -----

  /** Datos mínimos de todas las fichas para buscar posibles duplicados. */
  async fichasParaCruce(): Promise<FichaParaCruce[]> {
    const filas = await this.db.query(
      "select id, nombre, telefono_norm, email, telegram_chat_id, messenger_id, instagram_id, inmueble_ref, canal, creado_en from leads where agencia_id = $1 and not prueba order by creado_en desc limit 20000",
      [this.agenciaId],
    );
    return filas.map((f) => ({
      id: f.id, nombre: f.nombre, telefonoNorm: f.telefono_norm, email: f.email, telegramChatId: f.telegram_chat_id,
      messengerId: f.messenger_id, instagramId: f.instagram_id, inmuebleRef: f.inmueble_ref, canal: f.canal, creadoEn: isoONull(f.creado_en)!,
    }));
  }

  /** Parejas marcadas como «no es la misma persona», como claves «a|b» con a < b. */
  async distintos(): Promise<Set<string>> {
    const filas = await this.db.query("select a, b from leads_distintos where agencia_id = $1", [this.agenciaId]);
    return new Set(filas.map((f) => `${f.a}|${f.b}`));
  }

  async marcarDistintos(x: string, y: string) {
    const [a, b] = x < y ? [x, y] : [y, x];
    const r = await this.db.query(
      `insert into leads_distintos (agencia_id, a, b, en)
       select $1, $2, $3, $4 where exists (select 1 from leads where agencia_id = $1 and id = $2) and exists (select 1 from leads where agencia_id = $1 and id = $3)
       on conflict do nothing returning a`,
      [this.agenciaId, a, b, this.ahora()],
    );
    this.avisar("lead");
    return r.length > 0;
  }

  /**
   * Otras fichas con el mismo teléfono o el mismo email que esta: son la misma persona y se unen
   * solas. No cuenta las que alguien marcó como distintas ni las que tienen otra cuenta de la misma red.
   */
  async coincidenciasFuertes(id: string): Promise<{ id: string; motivo: "telefono" | "email" }[]> {
    const filas = await this.db.query(
      `select l2.id, l2.creado_en, l2.telegram_chat_id, l2.messenger_id, l2.instagram_id,
              (l1.telefono_norm is not null and length(l1.telefono_norm) >= 9 and l2.telefono_norm = l1.telefono_norm) as por_telefono,
              l1.telegram_chat_id as tg1, l1.messenger_id as ms1, l1.instagram_id as ig1
       from leads l1 join leads l2 on l2.agencia_id = l1.agencia_id and l2.id <> l1.id and not l2.prueba
         and ((l1.telefono_norm is not null and length(l1.telefono_norm) >= 9 and l2.telefono_norm = l1.telefono_norm)
              or (coalesce(l1.email, '') <> '' and lower(l2.email) = lower(l1.email)))
       where l1.agencia_id = $1 and l1.id = $2 and not l1.prueba
         and not exists (select 1 from leads_distintos d where d.agencia_id = $1 and d.a = least(l1.id, l2.id) and d.b = greatest(l1.id, l2.id))
       order by l2.creado_en limit 10`,
      [this.agenciaId, id],
    );
    return filas
      .filter((f) => !cuentasEnConflicto({ telegramChatId: f.tg1, messengerId: f.ms1, instagramId: f.ig1 }, { telegramChatId: f.telegram_chat_id, messengerId: f.messenger_id, instagramId: f.instagram_id }))
      .map((f) => ({ id: f.id, motivo: f.por_telefono ? "telefono" : "email" }));
  }

  /** Todas las parejas de fichas con el mismo teléfono o email que se pueden unir (sin cuentas de redes distintas). */
  async parejasFuertes(): Promise<[string, string, "telefono" | "email"][]> {
    const filas = await this.db.query(
      `select l1.id as a, l2.id as b,
              (l1.telefono_norm is not null and length(l1.telefono_norm) >= 9 and l2.telefono_norm = l1.telefono_norm) as por_telefono,
              l1.telegram_chat_id as tg1, l1.messenger_id as ms1, l1.instagram_id as ig1,
              l2.telegram_chat_id as tg2, l2.messenger_id as ms2, l2.instagram_id as ig2
       from leads l1 join leads l2 on l2.agencia_id = l1.agencia_id and l2.id > l1.id and not l2.prueba
         and ((l1.telefono_norm is not null and length(l1.telefono_norm) >= 9 and l2.telefono_norm = l1.telefono_norm)
              or (coalesce(l1.email, '') <> '' and lower(l2.email) = lower(l1.email)))
       where l1.agencia_id = $1 and not l1.prueba
         and not exists (select 1 from leads_distintos d where d.agencia_id = $1 and d.a = l1.id and d.b = l2.id)
       order by l1.creado_en limit 200`,
      [this.agenciaId],
    );
    return filas
      .filter((f) => !cuentasEnConflicto({ telegramChatId: f.tg1, messengerId: f.ms1, instagramId: f.ig1 }, { telegramChatId: f.tg2, messengerId: f.ms2, instagramId: f.ig2 }))
      .map((f) => [f.a, f.b, f.por_telefono ? "telefono" : "email"]);
  }

  /**
   * Une la ficha `absorbidoId` en `principalId`: su conversación, visitas, avisos, notas, documentos,
   * operaciones, quejas y oportunidades pasan a la principal, los datos que faltaban se rellenan y la
   * absorbida se borra. Todo queda apuntado en `uniones` para poder separarlas. El motor lo llama
   * con las colas de los dos contactos paradas, para no cruzarse con un turno del asistente.
   */
  async unirLeads(principalId: string, absorbidoId: string, motivo: "telefono" | "email" | "manual", quien: string | null): Promise<{ id: string } | null> {
    if (principalId === absorbidoId) return null;
    const [p] = await this.db.query("select * from leads where agencia_id = $1 and id = $2", [this.agenciaId, principalId]);
    const [b] = await this.db.query("select * from leads where agencia_id = $1 and id = $2", [this.agenciaId, absorbidoId]);
    if (!p || !b || p.prueba || b.prueba) return null;
    const red = cuentasEnConflicto(
      { telegramChatId: p.telegram_chat_id, messengerId: p.messenger_id, instagramId: p.instagram_id },
      { telegramChatId: b.telegram_chat_id, messengerId: b.messenger_id, instagramId: b.instagram_id },
    );
    if (red) throw new Error(`Cada ficha tiene su propia cuenta de ${NOMBRE_CANAL[red]}: no se pueden unir.`);
    const { cambios, antes } = juntarFichas(p, b);
    const canalesP = canalesDeFicha(p);
    const canales = canalesDeFicha(b).filter((c) => !canalesP.includes(c));
    const [msgsP, msgsB] = await Promise.all([
      this.db.query("select * from mensajes where agencia_id = $1 and lead_id = $2 order by seq", [this.agenciaId, principalId]),
      this.db.query("select * from mensajes where agencia_id = $1 and lead_id = $2 order by seq", [this.agenciaId, absorbidoId]),
    ]);
    // El asistente sigue con la conversación más reciente tal cual y recibe un resumen de la otra
    const sigueLaOtra = actividad(b) > actividad(p);
    const [conHistorial, otra, msgsOtra] = sigueLaOtra ? [b, p, msgsP] : [p, b, msgsB];
    const canalOtra = NOMBRE_CANAL[otra.canal as Canal] ?? otra.canal;
    const nota = transcripcion(msgsOtra.map(filaAMensaje), otra.nombre);
    const historial = [
      ...((conHistorial.historial ?? []) as HistorialModelo),
      { role: "user", content: [{ type: "text", text: `[Evento interno: este contacto es la misma persona que ${sigueLaOtra ? "ya era cliente y escribió" : "escribió"} por ${canalOtra} (${MOTIVO_UNION[motivo]}). Sus fichas se han unido: ahora es un solo cliente. ${nota ? `Lo que se habló por ${canalOtra}:\n${nota}` : `Por ${canalOtra} no hay mensajes.`}\nTenlo en cuenta y no le vuelvas a pedir lo que ya dio.]` }] },
      { role: "assistant", content: [{ type: "text", text: "(Anotado.)" }] },
    ] as HistorialModelo;

    const unionId = randomUUID();
    const ahora = this.ahora();
    const mover = (tabla: string, alias: string) => `${alias} as (update ${tabla} set lead_id = $2 where agencia_id = $1 and lead_id = $3 returning id)`;
    const movidos = { mensajes: "m", visitas: "v", avisos: "av", notas_lead: "n", archivos_lead: "ar", operaciones: "o", solicitudes: "s", propuestas_cruce: "pc" };
    // Un solo SQL: las filas que se mueven y el registro de la unión quedan a la vez o no quedan
    await this.db.query(
      `with ${Object.entries(movidos).filter(([t]) => t !== "propuestas_cruce").map(([t, a]) => mover(t, a)).join(",\n")},
       pc as (update propuestas_cruce x set lead_id = $2 where x.agencia_id = $1 and x.lead_id = $3
              and not exists (select 1 from propuestas_cruce y where y.agencia_id = $1 and y.lead_id = $2 and y.ref = x.ref and y.motivo = x.motivo and y.precio is not distinct from x.precio)
              returning id)
       insert into uniones (id, agencia_id, principal_id, absorbido_id, motivo, quien, ficha, antes, despues, historial_principal, canales, movidos, en)
       select $4, $1, $2, $3, $5, $6, (select to_jsonb(l) from leads l where l.agencia_id = $1 and l.id = $3), $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb,
         jsonb_build_object(${Object.entries(movidos).map(([t, a]) => `'${t}', (select coalesce(jsonb_agg(id), '[]'::jsonb) from ${a})`).join(", ")}), $11`,
      [this.agenciaId, principalId, absorbidoId, unionId, motivo, quien, JSON.stringify(antes), JSON.stringify(cambios), sigueLaOtra ? JSON.stringify(p.historial ?? []) : null, JSON.stringify(canales), ahora],
    );
    // Si la absorbida ya era principal de otras uniones, ahora lo es la nueva (para poder separarlas igual)
    await this.db.query("update uniones set principal_id = $2 where agencia_id = $1 and principal_id = $3", [this.agenciaId, principalId, absorbidoId]);
    await this.db.query(
      `insert into leads_distintos (agencia_id, a, b, en)
       select $1, least($2::uuid, case when a = $3 then b else a end), greatest($2::uuid, case when a = $3 then b else a end), en
       from leads_distintos where agencia_id = $1 and (a = $3 or b = $3) and (case when a = $3 then b else a end) <> $2
       on conflict do nothing`,
      [this.agenciaId, principalId, absorbidoId],
    );
    await this.escribirColumnas(principalId, { ...cambios, historial });
    await this.db.query("delete from leads where agencia_id = $1 and id = $2", [this.agenciaId, absorbidoId]);
    // Por dónde escribía la ficha absorbida (los canales de sus mensajes, no los datos que dio)
    const escritos = [...new Set(msgsB.filter((x) => x.de === "lead").map((x) => x.canal as Canal))];
    const deDonde = (escritos.length ? escritos : [b.canal as Canal]).map((c) => NOMBRE_CANAL[c] ?? c).join(" y ");
    await this.anadirMensaje(principalId, {
      de: "sistema",
      canal: b.canal,
      texto: `🔗 Mismo cliente: se ha unido su ficha de ${deDonde} (${MOTIVO_UNION[motivo]}${quien && motivo === "manual" ? `, por ${quien}` : ""})${b.nombre && b.nombre !== (p.nombre ?? b.nombre) ? `, que estaba a nombre de «${b.nombre}»` : ""}. Ahora es una sola conversación.`,
    });
    this.avisar("lead");
    return { id: unionId };
  }

  /** Escribe columnas de `leads` tal cual (nombres de la tabla), con jsonb donde toca. */
  private async escribirColumnas(id: string, cols: Record<string, unknown>) {
    const json = new Set(["cualificacion", "busquedas", "historial"]);
    const entradas = Object.entries(cols);
    if (!entradas.length) return;
    const vals: unknown[] = [this.agenciaId, id];
    const sets = entradas.map(([col, v]) => {
      if (!/^[a-z_]+$/.test(col)) throw new Error(`Columna no válida: ${col}`);
      vals.push(json.has(col) ? JSON.stringify(v ?? (col === "cualificacion" ? {} : [])) : v);
      return `${col} = $${vals.length}${json.has(col) ? "::jsonb" : ""}`;
    });
    await this.db.query(`update leads set ${sets.join(", ")} where agencia_id = $1 and id = $2`, vals);
  }

  /** Fichas unidas en esta (que se pueden separar), para la ficha del panel. */
  async uniones(principalId: string): Promise<{ id: string; absorbidoId: string; nombre: string | null; canales: Canal[]; canal: Canal; motivo: string; quien: string | null; en: string }[]> {
    const filas = await this.db.query(
      "select id, absorbido_id, motivo, quien, en, canales, ficha->>'nombre' as nombre, ficha->>'canal' as canal, ficha->>'telefono' as telefono, ficha->>'email' as email, ficha->>'telegram_chat_id' as telegram_chat_id, ficha->>'messenger_id' as messenger_id, ficha->>'instagram_id' as instagram_id from uniones where agencia_id = $1 and principal_id = $2 and separada_en is null order by en desc",
      [this.agenciaId, principalId],
    );
    return filas.map((f) => ({ id: f.id, absorbidoId: f.absorbido_id, nombre: f.nombre, canales: canalesDeFicha(f), canal: f.canal, motivo: f.motivo, quien: f.quien, en: isoONull(f.en)! }));
  }

  async union(id: string): Promise<{ id: string; principalId: string; absorbidoId: string } | undefined> {
    const [f] = await this.db.query("select id, principal_id, absorbido_id from uniones where agencia_id = $1 and id = $2 and separada_en is null", [this.agenciaId, id]);
    return f ? { id: f.id, principalId: f.principal_id, absorbidoId: f.absorbido_id } : undefined;
  }

  /** Fichas absorbidas en los últimos días y en cuál están ahora (el panel salta a la principal). */
  async absorbidos(dias = 30): Promise<Record<string, string>> {
    const desde = new Date(this.reloj().getTime() - dias * 86_400_000).toISOString();
    const filas = await this.db.query("select absorbido_id, principal_id from uniones where agencia_id = $1 and separada_en is null and en > $2", [this.agenciaId, desde]);
    return Object.fromEntries(filas.map((f) => [f.absorbido_id, f.principal_id]));
  }

  /**
   * Deshace una unión: la ficha absorbida vuelve tal como estaba, con lo que se movió (y los mensajes
   * que llegaron después por canales que solo eran suyos), y la principal recupera los datos que
   * tenía. Las dos quedan marcadas como personas distintas para que no se vuelvan a unir solas.
   */
  async separarUnion(id: string, quien: string | null): Promise<{ principalId: string; absorbidoId: string } | null> {
    const [u] = await this.db.query("select * from uniones where agencia_id = $1 and id = $2 and separada_en is null", [this.agenciaId, id]);
    if (!u) return null;
    const [p] = await this.db.query("select * from leads where agencia_id = $1 and id = $2", [this.agenciaId, u.principal_id]);
    if (!p) return null;
    const [ya] = await this.db.query("select id from leads where id = $1", [u.absorbido_id]);
    if (ya) throw new Error("Esa ficha ya existe por separado");
    await this.db.query("insert into leads select * from jsonb_populate_record(null::leads, $1::jsonb)", [JSON.stringify(u.ficha)]);
    const movidos = (u.movidos ?? {}) as Record<string, string[]>;
    for (const tabla of ["mensajes", "visitas", "avisos", "notas_lead", "archivos_lead", "operaciones", "solicitudes", "propuestas_cruce"]) {
      const ids = movidos[tabla] ?? [];
      if (ids.length) await this.db.query(`update ${tabla} set lead_id = $3 where agencia_id = $1 and lead_id = $2 and id = any($4::uuid[])`, [this.agenciaId, u.principal_id, u.absorbido_id, ids]);
    }
    const canales = (u.canales ?? []) as Canal[];
    if (canales.length) {
      // Lo que escribió (o se le contestó) después por un canal que solo tenía la absorbida es suyo
      await this.db.query("update mensajes set lead_id = $3 where agencia_id = $1 and lead_id = $2 and en >= $4 and canal = any($5::text[]) and de <> 'sistema'", [this.agenciaId, u.principal_id, u.absorbido_id, u.en, canales]);
    }
    // La principal recupera lo que tenía en cada dato que se rellenó, si nadie lo ha cambiado después
    const antes = (u.antes ?? {}) as Record<string, unknown>;
    const despues = (u.despues ?? {}) as Record<string, unknown>;
    const restaurar: Record<string, unknown> = {};
    for (const [col, v] of Object.entries(despues)) {
      if (mismoValor(p[col], v)) restaurar[col] = antes[col] ?? null;
    }
    // Lo que no se puede deshacer dato a dato (fechas y canal) se recalcula con los mensajes de cada una
    for (const col of ["ultimo_mensaje_lead_en", "ultimo_mensaje_agente_en", "primera_respuesta_en", "creado_en", "canal", "seguimientos_enviados"]) delete restaurar[col];
    const nombreB = u.ficha?.nombre as string | null;
    const notaSeparar = `[Evento interno: ${quien ?? "La agencia"} ha separado de este contacto la ficha de ${nombreB ?? "otra persona"} (${canalesDeFicha(u.ficha).map((c) => NOMBRE_CANAL[c]).join(", ") || NOMBRE_CANAL[u.ficha?.canal as Canal]}): era otra persona. Lo que se habló por ahí no es de este cliente; no lo uses.]`;
    const historialP = [
      ...((u.historial_principal ?? p.historial ?? []) as HistorialModelo),
      { role: "user", content: [{ type: "text", text: notaSeparar }] },
      { role: "assistant", content: [{ type: "text", text: "(Anotado.)" }] },
    ];
    await this.escribirColumnas(u.principal_id, { ...restaurar, historial: historialP });
    for (const leadId of [u.principal_id, u.absorbido_id]) await this.recalcularFechas(leadId);
    await this.db.query("update uniones set separada_en = $3 where agencia_id = $1 and id = $2", [this.agenciaId, id, this.ahora()]);
    await this.marcarDistintos(u.principal_id, u.absorbido_id);
    const [pn] = await this.db.query("select nombre from leads where id = $1", [u.principal_id]);
    await this.anadirMensaje(u.principal_id, { de: "sistema", canal: p.canal, texto: `✂ Se ha separado la ficha de ${nombreB ?? "otro contacto"}${quien ? ` (por ${quien})` : ""}: era otra persona.` });
    await this.anadirMensaje(u.absorbido_id, { de: "sistema", canal: u.ficha?.canal ?? "whatsapp", texto: `✂ Separado de la ficha de ${pn?.nombre ?? "otro contacto"}${quien ? ` (por ${quien})` : ""}: era otra persona.` });
    this.avisar("lead");
    return { principalId: u.principal_id, absorbidoId: u.absorbido_id };
  }

  /** Fechas y canal de una ficha según sus mensajes (después de mover mensajes de una a otra). */
  private async recalcularFechas(id: string) {
    await this.db.query(
      `update leads l set
         ultimo_mensaje_lead_en = (select max(en) from mensajes where lead_id = l.id and de = 'lead'),
         ultimo_mensaje_agente_en = (select max(en) from mensajes where lead_id = l.id and de in ('agente', 'comercial')),
         primera_respuesta_en = (select min(en) from mensajes where lead_id = l.id and de in ('agente', 'comercial')),
         canal = coalesce((select canal from mensajes where lead_id = l.id and de = 'lead' order by seq desc limit 1), l.canal)
       where agencia_id = $1 and id = $2`,
      [this.agenciaId, id],
    );
  }

  /**
   * Todos los contactos para la pestaña Clientes, sin la conversación: solo los datos de la ficha
   * y cuántos mensajes, visitas, notas, documentos y operaciones tiene cada uno.
   */
  async clientes(limite = 5000): Promise<Cliente[]> {
    const filas = await this.db.query(
      `select ${Object.values(COLUMNAS_LEAD).map((c) => `l.${c}`).join(", ")}, l.id, l.creado_en,
         greatest(l.creado_en, l.ultimo_mensaje_lead_en, l.ultimo_mensaje_agente_en) as ultima_actividad,
         coalesce(m.n, 0)::int as n_mensajes, coalesce(v.n, 0)::int as n_visitas, coalesce(n.n, 0)::int as n_notas,
         coalesce(a.n, 0)::int as n_archivos, coalesce(o.n, 0)::int as n_operaciones
       from leads l
       left join (select lead_id, count(*) as n from mensajes where agencia_id = $1 and de <> 'sistema' group by lead_id) m on m.lead_id = l.id
       left join (select lead_id, count(*) as n from visitas where agencia_id = $1 and estado = 'agendada' group by lead_id) v on v.lead_id = l.id
       left join (select lead_id, count(*) as n from notas_lead where agencia_id = $1 group by lead_id) n on n.lead_id = l.id
       left join (select lead_id, count(*) as n from archivos_lead where agencia_id = $1 group by lead_id) a on a.lead_id = l.id
       left join (select lead_id, count(*) as n from operaciones where agencia_id = $1 and lead_id is not null group by lead_id) o on o.lead_id = l.id
       where l.agencia_id = $1 and not l.prueba
       order by ultima_actividad desc nulls last limit $2`,
      [this.agenciaId, limite],
    );
    return filas.map((f) => {
      const { mensajes: _, ...lead } = filaALead(f);
      return {
        ...lead,
        ultimaActividad: f.ultima_actividad ?? f.creado_en,
        cuenta: { mensajes: f.n_mensajes, visitas: f.n_visitas, notas: f.n_notas, archivos: f.n_archivos, operaciones: f.n_operaciones },
      };
    });
  }

  /** Todas las visitas de un contacto, también las canceladas (ficha de la pestaña Clientes). */
  async visitasDe(leadId: string): Promise<Visita[]> {
    const filas = await this.db.query("select * from visitas where agencia_id = $1 and lead_id = $2 order by inicio desc", [this.agenciaId, leadId]);
    return filas.map(filaAVisita);
  }

  /** Fotos y documentos que ha mandado un contacto, sin el contenido. */
  async archivosDe(leadId: string): Promise<{ id: string; tipo: string; nombre: string | null; en: string }[]> {
    const filas = await this.db.query("select id, tipo, nombre, en from archivos_lead where agencia_id = $1 and lead_id = $2 order by en desc", [this.agenciaId, leadId]);
    return filas.map((f) => ({ id: f.id, tipo: f.tipo, nombre: f.nombre, en: f.en }));
  }

  /** Plazo de conservación: borra los contactos sin actividad desde `antesDe` y sin visitas pendientes. */
  async purgarAntiguos(antesDe: Date, ahora: Date): Promise<number> {
    const r = await this.db.query(
      `delete from leads l
       where l.agencia_id = $1
         and greatest(l.creado_en, coalesce(l.ultimo_mensaje_lead_en, l.creado_en), coalesce(l.ultimo_mensaje_agente_en, l.creado_en)) < $2
         and not exists (select 1 from visitas v where v.lead_id = l.id and v.estado = 'agendada' and v.fin > $3)
       returning l.id`,
      [this.agenciaId, antesDe.toISOString(), ahora.toISOString()],
    );
    if (r.length) this.avisar("lead");
    return r.length;
  }

  async candidatosSeguimiento(): Promise<string[]> {
    const filas = await this.db.query(
      `select l.id from leads l
       where l.agencia_id = $1 and not l.prueba and l.estado in ('nuevo', 'conversando', 'cualificado') and l.ultimo_mensaje_agente_en is not null
         and (l.ultimo_mensaje_lead_en is null or l.ultimo_mensaje_agente_en >= l.ultimo_mensaje_lead_en)`,
      [this.agenciaId],
    );
    return filas.map((f) => f.id);
  }
}
