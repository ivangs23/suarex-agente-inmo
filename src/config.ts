import fs from "node:fs";
import path from "node:path";

export interface Comercial {
  id: string;
  nombre: string;
  email: string;
  telefono: string;
  zonas: string[];
}

export interface AgenciaConfig {
  nombre: string;
  ciudad: string;
  telefono: string;
  web: string;
  politicaPrivacidadUrl: string;
  asistente: { nombre: string; tono: string; idioma: string };
  horarioVisitas: {
    zonaHoraria: string;
    duracionMinutos: number;
    dias: Record<string, string[]>;
    antelacionMinimaHoras: number;
    diasVista: number;
  };
  comerciales: Comercial[];
  cualificacion: { id: string; pregunta: string }[];
  seguimientos: { minutosTrasSilencio: number[]; plantillaFueraDeVentana: string };
  whatsapp: {
    primerContactoTrasLeadDePortal: boolean;
    plantillaPrimerContacto: string;
    /** Texto de cada plantilla tal como está aprobada en Meta; {{1}}, {{2}}... son parámetros. */
    plantillas: Record<string, string>;
  };
  pasarAHumanoSi: string[];
}

export interface Inmueble {
  ref: string;
  titulo: string;
  operacion: "venta" | "alquiler";
  precio: number;
  barrio: string;
  direccion: string;
  m2: number;
  habitaciones: number;
  banos: number;
  planta: string;
  extras: string[];
  comunidad?: number;
  ibi?: number;
  condiciones?: string;
  estado: "disponible" | "reservado" | "vendido" | "alquilado";
  comercial: string;
}

const root = process.cwd();
const configDir = process.env.CONFIG_DIR ?? path.join(root, "config");
const dataDir = process.env.DATA_DIR ?? path.join(root, "data");

export function cargarAgencia(): AgenciaConfig {
  return JSON.parse(fs.readFileSync(path.join(configDir, "agencia.json"), "utf8"));
}

export function cargarInmuebles(): Inmueble[] {
  return JSON.parse(fs.readFileSync(path.join(dataDir, "inmuebles.json"), "utf8"));
}

export const entorno = {
  puerto: Number(process.env.PORT ?? 3000),
  modelo: process.env.CLAUDE_MODEL ?? "claude-opus-5-5",
  esfuerzo: (process.env.CLAUDE_EFFORT ?? "low") as "low" | "medium" | "high",
  dbPath: process.env.DB_PATH ?? path.join(dataDir, "db.json"),
  // Espera para agrupar varios mensajes seguidos del mismo contacto antes de responder
  agruparMs: Number(process.env.AGRUPAR_MS ?? 3000),
  // Multiplica los tiempos de seguimiento (0.001 = minutos se convierten en ~60 ms) para enseñarlo en vivo
  escalaSeguimientos: Number(process.env.ESCALA_SEGUIMIENTOS ?? 1),
  whatsapp: {
    activo: Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
    token: process.env.WHATSAPP_TOKEN ?? "",
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN ?? "",
    appSecret: process.env.WHATSAPP_APP_SECRET ?? "",
    apiVersion: process.env.WHATSAPP_API_VERSION ?? "v23.0",
    idiomaPlantillas: process.env.WHATSAPP_IDIOMA_PLANTILLAS ?? "es",
  },
  email: {
    activo: Boolean(process.env.SMTP_HOST),
    host: process.env.SMTP_HOST ?? "",
    port: Number(process.env.SMTP_PORT ?? 587),
    user: process.env.SMTP_USER ?? "",
    pass: process.env.SMTP_PASS ?? "",
    from: process.env.EMAIL_FROM ?? "",
    tokenEntrante: process.env.EMAIL_WEBHOOK_TOKEN ?? "",
  },
  crmWebhookUrl: process.env.CRM_WEBHOOK_URL ?? "",
};
