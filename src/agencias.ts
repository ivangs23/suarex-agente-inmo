import { randomUUID } from "node:crypto";
import type { Db } from "./db/index.js";
import type { Agencia, AgenciaConfig, ModoWhatsApp, PlanId, PlazoId } from "./tipos.js";
import type { CredencialesBuzon, PosicionBuzon } from "./buzon.js";
import type { CredPaginaMeta } from "./canales.js";
import { cifrar, descifrar, tokenAleatorio } from "./cifrado.js";
import { bus } from "./repo.js";

export function configPorDefecto(nombre: string): AgenciaConfig {
  return {
    ciudad: "",
    telefono: "",
    web: "",
    politicaPrivacidadUrl: "",
    legal: { titular: "", nif: "", direccion: "", email: "" },
    conservacionMeses: 12,
    asistente: {
      nombre: "Lucía",
      tono: "cercano y profesional, tuteando salvo que el cliente use usted; mensajes cortos, como en WhatsApp",
      idioma: "español (responde en el idioma del cliente si escribe en otro)",
    },
    horarioVisitas: {
      zonaHoraria: "Europe/Madrid",
      duracionMinutos: 45,
      dias: {
        lunes: ["10:00-14:00", "16:30-19:30"],
        martes: ["10:00-14:00", "16:30-19:30"],
        miercoles: ["10:00-14:00", "16:30-19:30"],
        jueves: ["10:00-14:00", "16:30-19:30"],
        viernes: ["10:00-14:00", "16:30-19:00"],
        sabado: ["10:00-13:30"],
        domingo: [],
      },
      antelacionMinimaHoras: 3,
      diasVista: 7,
    },
    cualificacion: [
      { id: "operacion", pregunta: "¿Buscas comprar o alquilar?" },
      { id: "presupuesto", pregunta: "¿Qué presupuesto máximo manejas?" },
      { id: "financiacion", pregunta: "Si es compra: ¿necesitas hipoteca y la tienes ya preaprobada? Si es alquiler: ¿cuántas personas vivirían y cuáles son sus ingresos aproximados?" },
      { id: "plazo", pregunta: "¿Para cuándo lo necesitas?" },
    ],
    seguimientos: { minutosTrasSilencio: [240, 1440, 4320], plantillaFueraDeVentana: "seguimiento_visita" },
    whatsapp: {
      primerContactoTrasLeadDePortal: true,
      plantillaPrimerContacto: "primer_contacto_lead",
      plantillas: {
        primer_contacto_lead: `Hola {{1}}, soy Lucía, el asistente automático de ${nombre}. Te acabo de responder por email sobre {{2}}. Si te va mejor, seguimos por aquí. Para dejar de recibir mensajes, responde BAJA.`,
        seguimiento_visita: `Hola {{1}}, soy Lucía, de ${nombre}. ¿Sigues interesado en {{2}}? Si quieres, te propongo un par de horarios para verlo esta semana.`,
        recordatorio_visita: `Hola {{1}}, te recuerdo tu visita a {{2}} el {{3}}. Si no puedes venir, contesta a este mensaje y buscamos otro hueco.`,
        opinion_visita: `Hola {{1}}, soy Lucía, de ${nombre}. ¿Qué te pareció {{2}}? Cuéntame y te ayudo con el siguiente paso.`,
        novedad_inmueble: `Hola {{1}}, soy Lucía, de ${nombre}. Tenemos un inmueble que encaja con lo que buscabas: {{2}} ({{3}}). ¿Quieres que te pase fotos o te busco un hueco para verlo? Para dejar de recibir mensajes, responde BAJA.`,
      },
    },
    recordatorios: { horasAntes: 24, plantilla: "recordatorio_visita" },
    trasVisita: { horasDespues: 3 },
    resumen: { activo: true, hora: 8, para: "" },
    asignacion: { cliente: "primero", reparto: "turnos" },
    pasarAHumanoSi: [
      "el cliente pide hablar con una persona",
      "quiere negociar el precio o hacer una oferta",
      "preguntas legales, fiscales o de la hipoteca que van más allá de lo básico",
      "una queja o un cliente molesto",
      "es un propietario que quiere vender o alquilar su vivienda (captación: muy valioso, avisar ya)",
    ],
  };
}

const filaAAgencia = (f: any): Agencia => ({
  id: f.id,
  slug: f.slug,
  nombre: f.nombre,
  config: f.config,
  modoDemo: f.modo_demo,
  activa: f.activa,
  emailToken: f.email_token,
  whatsappPhoneNumberId: f.whatsapp_phone_number_id,
  tieneWhatsapp: Boolean(f.whatsapp_credenciales),
  whatsappModo: f.whatsapp_modo === "compartido" ? "compartido" : "independiente",
  telegramBot: f.telegram_bot ?? null,
  tieneTelegram: Boolean(f.telegram_credenciales),
  metaPagina: f.meta_pagina_credenciales && f.meta_pagina_id
    ? { id: f.meta_pagina_id, nombre: f.meta_pagina_nombre ?? null, instagramId: f.instagram_id ?? null, instagramUsuario: f.instagram_usuario ?? null }
    : null,
  buzon: f.buzon_credenciales ? { usuario: f.buzon_usuario, revisado: f.buzon_revisado ? new Date(f.buzon_revisado).toISOString() : null, error: f.buzon_error ?? null } : null,
  plan: f.plan ?? "agencia",
  plazo: f.plazo ?? "mensual",
  planDesde: f.plan_desde ? new Date(f.plan_desde).toISOString() : new Date(f.creada_en).toISOString(),
  planHasta: f.plan_hasta ? fechaYmd(f.plan_hasta) : null,
  creadaEn: f.creada_en,
});

/** Una columna date llega como Date (pg) o como texto; siempre AAAA-MM-DD. */
const fechaYmd = (v: unknown) => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}` : String(v).slice(0, 10));

export function slugDe(nombre: string) {
  return nombre.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "agencia";
}

export class Agencias {
  constructor(private db: Db) {}

  async crear(d: { nombre: string; slug?: string; modoDemo?: boolean; config?: AgenciaConfig; plan?: PlanId; plazo?: PlazoId }): Promise<Agencia> {
    const id = randomUUID();
    let slug = d.slug ?? slugDe(d.nombre);
    const [existe] = await this.db.query("select 1 from agencias where slug = $1", [slug]);
    if (existe) slug = `${slug}-${id.slice(0, 4)}`;
    await this.db.query(
      "insert into agencias (id, slug, nombre, config, modo_demo, email_token, plan, plazo) values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)",
      [id, slug, d.nombre, JSON.stringify(d.config ?? configPorDefecto(d.nombre)), d.modoDemo ?? false, tokenAleatorio(18), d.plan ?? "agencia", d.plazo ?? "mensual"],
    );
    return (await this.porId(id))!;
  }

  async listar(): Promise<Agencia[]> {
    return (await this.db.query("select * from agencias order by creada_en desc")).map(filaAAgencia);
  }

  async porId(id: string) {
    const [f] = await this.db.query("select * from agencias where id = $1", [id]);
    return f ? filaAAgencia(f) : undefined;
  }

  async porSlug(slug: string) {
    const [f] = await this.db.query("select * from agencias where slug = $1 and activa", [slug]);
    return f ? filaAAgencia(f) : undefined;
  }

  async porEmailToken(token: string) {
    const [f] = await this.db.query("select * from agencias where email_token = $1 and activa", [token]);
    return f ? filaAAgencia(f) : undefined;
  }

  async porNumeroWhatsApp(phoneNumberId: string) {
    const [f] = await this.db.query("select * from agencias where whatsapp_phone_number_id = $1 and activa", [phoneNumberId]);
    return f ? filaAAgencia(f) : undefined;
  }

  async actualizar(id: string, c: { nombre?: string; config?: AgenciaConfig; modoDemo?: boolean; activa?: boolean }) {
    await this.db.query(
      `update agencias set nombre = coalesce($2, nombre), config = coalesce($3::jsonb, config),
       modo_demo = coalesce($4, modo_demo), activa = coalesce($5, activa) where id = $1`,
      [id, c.nombre ?? null, c.config ? JSON.stringify(c.config) : null, c.modoDemo ?? null, c.activa ?? null],
    );
    bus.emit("cambio", { agenciaId: id, evento: "agencia" });
    return this.porId(id);
  }

  /**
   * Cambia el plan, el plazo o la fecha de pago. Cambiar de plan es inmediato y renueva plan_desde.
   * `planHasta`: undefined = no tocar, null = quitar.
   */
  async cambiarPlan(id: string, c: { plan?: PlanId; plazo?: PlazoId; planHasta?: string | null }, ahora = new Date()) {
    await this.db.query(
      `update agencias set
         plan_desde = case when $2::text is not null and $2::text <> plan then $6 else plan_desde end,
         plan = coalesce($2, plan), plazo = coalesce($3, plazo),
         plan_hasta = case when $5 then $4::date else plan_hasta end
       where id = $1`,
      [id, c.plan ?? null, c.plazo ?? null, c.planHasta ?? null, c.planHasta !== undefined, ahora],
    );
    bus.emit("cambio", { agenciaId: id, evento: "agencia" });
    return this.porId(id);
  }

  /** Al desconectar (null) el modo vuelve a independiente; la agenda se conserva por si se reconecta. */
  async guardarWhatsApp(id: string, d: { phoneNumberId: string; token: string; wabaId?: string; pin?: string } | null, modo: ModoWhatsApp = "independiente") {
    await this.db.query("update agencias set whatsapp_phone_number_id = $2, whatsapp_credenciales = $3, whatsapp_modo = $4 where id = $1", [
      id,
      d?.phoneNumberId ?? null,
      d ? cifrar(JSON.stringify({ token: d.token, ...(d.wabaId ? { wabaId: d.wabaId } : {}), ...(d.pin ? { pin: d.pin } : {}) })) : null,
      d ? modo : "independiente",
    ]);
  }

  async credencialesWhatsApp(id: string): Promise<{ phoneNumberId: string; token: string; wabaId?: string; pin?: string } | null> {
    const [f] = await this.db.query("select whatsapp_phone_number_id, whatsapp_credenciales from agencias where id = $1", [id]);
    if (!f?.whatsapp_credenciales || !f.whatsapp_phone_number_id) return null;
    return { phoneNumberId: f.whatsapp_phone_number_id, ...JSON.parse(descifrar(f.whatsapp_credenciales)) };
  }

  /** Agencia de la página de Facebook (Messenger) o de la cuenta de Instagram que recibe el mensaje. */
  async porPaginaMeta(id: string, canal: "messenger" | "instagram") {
    const col = canal === "instagram" ? "instagram_id" : "meta_pagina_id";
    const [f] = await this.db.query(`select * from agencias where ${col} = $1 and activa and meta_pagina_credenciales is not null`, [id]);
    return f ? filaAAgencia(f) : undefined;
  }

  /** Agencia que ya tiene conectada esa página o esa cuenta de Instagram (para no conectarla dos veces). */
  async conPaginaMeta(paginaId: string, instagramId: string | null) {
    const [f] = await this.db.query("select * from agencias where meta_pagina_id = $1 or ($2::text is not null and instagram_id = $2)", [paginaId, instagramId]);
    return f ? filaAAgencia(f) : undefined;
  }

  async guardarPaginaMeta(id: string, d: { paginaId: string; nombre: string; token: string; instagramId: string | null; instagramUsuario: string | null } | null) {
    await this.db.query(
      "update agencias set meta_pagina_id = $2, meta_pagina_nombre = $3, meta_pagina_credenciales = $4, instagram_id = $5, instagram_usuario = $6 where id = $1",
      [id, d?.paginaId ?? null, d?.nombre ?? null, d ? cifrar(JSON.stringify({ token: d.token })) : null, d?.instagramId ?? null, d?.instagramUsuario ?? null],
    );
    bus.emit("cambio", { agenciaId: id, evento: "agencia" });
  }

  async credencialesPaginaMeta(id: string): Promise<CredPaginaMeta | null> {
    const [f] = await this.db.query("select meta_pagina_id, meta_pagina_credenciales, instagram_id from agencias where id = $1", [id]);
    if (!f?.meta_pagina_credenciales || !f.meta_pagina_id) return null;
    return { paginaId: f.meta_pagina_id, instagramId: f.instagram_id ?? null, ...JSON.parse(descifrar(f.meta_pagina_credenciales)) };
  }

  async porSecretoTelegram(secreto: string) {
    const [f] = await this.db.query("select * from agencias where telegram_secreto = $1 and activa", [secreto]);
    return f ? filaAAgencia(f) : undefined;
  }

  async guardarTelegram(id: string, d: { token: string; secreto: string; bot: string } | null) {
    await this.db.query("update agencias set telegram_credenciales = $2, telegram_secreto = $3, telegram_bot = $4 where id = $1", [
      id,
      d ? cifrar(JSON.stringify({ token: d.token })) : null,
      d?.secreto ?? null,
      d?.bot ?? null,
    ]);
  }

  async guardarBuzon(id: string, cred: CredencialesBuzon | null) {
    await this.db.query(
      "update agencias set buzon_credenciales = $2, buzon_usuario = $3, buzon_posicion = null, buzon_revisado = null, buzon_error = null where id = $1",
      [id, cred ? cifrar(JSON.stringify(cred)) : null, cred?.usuario ?? null],
    );
  }

  async buzon(id: string): Promise<{ cred: CredencialesBuzon; posicion: PosicionBuzon | null } | null> {
    const [f] = await this.db.query("select buzon_credenciales, buzon_posicion from agencias where id = $1", [id]);
    if (!f?.buzon_credenciales) return null;
    return { cred: JSON.parse(descifrar(f.buzon_credenciales)), posicion: f.buzon_posicion ?? null };
  }

  async anotarBuzon(id: string, d: { posicion?: PosicionBuzon; revisado: Date; error: string | null }) {
    await this.db.query(
      "update agencias set buzon_posicion = coalesce($2::jsonb, buzon_posicion), buzon_revisado = $3, buzon_error = $4 where id = $1 and buzon_credenciales is not null",
      [id, d.posicion ? JSON.stringify(d.posicion) : null, d.revisado, d.error],
    );
  }

  async credencialesTelegram(id: string): Promise<{ token: string; secreto: string } | null> {
    const [f] = await this.db.query("select telegram_credenciales, telegram_secreto from agencias where id = $1", [id]);
    if (!f?.telegram_credenciales) return null;
    return { secreto: f.telegram_secreto, ...JSON.parse(descifrar(f.telegram_credenciales)) };
  }

  /**
   * Reserva el resumen del día `ymd` para la agencia. Devuelve true solo la primera vez, así que
   * aunque haya varios procesos o reinicios el resumen sale una sola vez al día.
   */
  async reservarResumen(id: string, ymd: string): Promise<boolean> {
    const filas = await this.db.query(
      "update agencias set resumen_enviado = $2 where id = $1 and (resumen_enviado is null or resumen_enviado < $2) returning id",
      [id, ymd],
    );
    return filas.length > 0;
  }

  async regenerarEmailToken(id: string) {
    await this.db.query("update agencias set email_token = $2 where id = $1", [id, tokenAleatorio(18)]);
    return this.porId(id);
  }
}
