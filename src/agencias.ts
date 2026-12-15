import { randomUUID } from "node:crypto";
import type { Db } from "./db/index.js";
import type { Agencia, AgenciaConfig } from "./tipos.js";
import { cifrar, descifrar, tokenAleatorio } from "./cifrado.js";
import { bus } from "./repo.js";

export function configPorDefecto(nombre: string): AgenciaConfig {
  return {
    ciudad: "",
    telefono: "",
    web: "",
    politicaPrivacidadUrl: "",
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
      },
    },
    recordatorios: { horasAntes: 24, plantilla: "recordatorio_visita" },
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
  telegramBot: f.telegram_bot ?? null,
  tieneTelegram: Boolean(f.telegram_credenciales),
  creadaEn: f.creada_en,
});

export function slugDe(nombre: string) {
  return nombre.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "agencia";
}

export class Agencias {
  constructor(private db: Db) {}

  async crear(d: { nombre: string; slug?: string; modoDemo?: boolean; config?: AgenciaConfig }): Promise<Agencia> {
    const id = randomUUID();
    let slug = d.slug ?? slugDe(d.nombre);
    const [existe] = await this.db.query("select 1 from agencias where slug = $1", [slug]);
    if (existe) slug = `${slug}-${id.slice(0, 4)}`;
    await this.db.query(
      "insert into agencias (id, slug, nombre, config, modo_demo, email_token) values ($1, $2, $3, $4::jsonb, $5, $6)",
      [id, slug, d.nombre, JSON.stringify(d.config ?? configPorDefecto(d.nombre)), d.modoDemo ?? false, tokenAleatorio(18)],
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

  async guardarWhatsApp(id: string, d: { phoneNumberId: string; token: string } | null) {
    await this.db.query("update agencias set whatsapp_phone_number_id = $2, whatsapp_credenciales = $3 where id = $1", [
      id,
      d?.phoneNumberId ?? null,
      d ? cifrar(JSON.stringify({ token: d.token })) : null,
    ]);
  }

  async credencialesWhatsApp(id: string): Promise<{ phoneNumberId: string; token: string } | null> {
    const [f] = await this.db.query("select whatsapp_phone_number_id, whatsapp_credenciales from agencias where id = $1", [id]);
    if (!f?.whatsapp_credenciales || !f.whatsapp_phone_number_id) return null;
    return { phoneNumberId: f.whatsapp_phone_number_id, ...JSON.parse(descifrar(f.whatsapp_credenciales)) };
  }

  async porTelegramWebhook(token: string) {
    const [f] = await this.db.query("select * from agencias where telegram_webhook_token = $1 and activa", [token]);
    return f ? filaAAgencia(f) : undefined;
  }

  /** Guarda el bot cifrado con un secreto nuevo para su webhook. Devuelve las credenciales y la ruta del webhook. */
  async guardarTelegram(id: string, d: { token: string; bot: string } | null) {
    if (!d) {
      await this.db.query("update agencias set telegram_credenciales = null, telegram_bot = null, telegram_webhook_token = null where id = $1", [id]);
      return null;
    }
    const cred = { token: d.token, secreto: tokenAleatorio(24) };
    const ruta = tokenAleatorio(18);
    await this.db.query("update agencias set telegram_credenciales = $2, telegram_bot = $3, telegram_webhook_token = $4 where id = $1", [
      id,
      cifrar(JSON.stringify(cred)),
      d.bot,
      ruta,
    ]);
    return { cred, ruta };
  }

  async credencialesTelegram(id: string): Promise<{ token: string; secreto: string } | null> {
    const [f] = await this.db.query("select telegram_credenciales from agencias where id = $1", [id]);
    return f?.telegram_credenciales ? JSON.parse(descifrar(f.telegram_credenciales)) : null;
  }

  /** Agencias con bot, para volver a registrar su webhook al arrancar (por si cambia URL_BASE). */
  async conTelegram(): Promise<{ id: string; ruta: string }[]> {
    const filas = await this.db.query("select id, telegram_webhook_token from agencias where telegram_credenciales is not null and telegram_webhook_token is not null");
    return filas.map((f) => ({ id: f.id, ruta: f.telegram_webhook_token }));
  }

  async regenerarEmailToken(id: string) {
    await this.db.query("update agencias set email_token = $2 where id = $1", [id, tokenAleatorio(18)]);
    return this.porId(id);
  }
}
