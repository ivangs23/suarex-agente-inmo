import type Anthropic from "@anthropic-ai/sdk";

/** Configuración de cada agencia, editable desde el panel. */
export interface AgenciaConfig {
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
  cualificacion: { id: string; pregunta: string }[];
  seguimientos: { minutosTrasSilencio: number[]; plantillaFueraDeVentana: string };
  whatsapp: {
    primerContactoTrasLeadDePortal: boolean;
    plantillaPrimerContacto: string;
    /** Texto de cada plantilla tal como está aprobada en Meta; {{1}}, {{2}}... son parámetros. */
    plantillas: Record<string, string>;
  };
  pasarAHumanoSi: string[];
  /** Pregunta al cliente qué le pareció la visita, horas después. horasDespues 0 = desactivado. */
  trasVisita?: { horasDespues: number };
  /** Recordatorio al cliente antes de la visita. horasAntes 0 = desactivado. */
  recordatorios?: { horasAntes: number; plantilla: string };
  /** Datos de la agencia como responsable del tratamiento, para su política de privacidad. */
  legal?: { titular: string; nif: string; direccion: string; email: string };
  /**
   * Resumen diario por email para la agencia: contactos nuevos, visitas del día y pendientes.
   * `para`: emails separados por comas; vacío = los administradores de la agencia.
   */
  resumen?: { activo: boolean; hora: number; para: string };
  /**
   * Reparto entre comerciales. cliente: "primero" = el cliente se queda con el primer comercial que
   * lo atiende; "piso" = cada visita la hace el comercial del piso. reparto: cómo se asignan los
   * clientes sin piso (o cuyo comercial no está activo): "turnos" equilibra, "zona" mira las zonas.
   */
  asignacion?: { cliente: "primero" | "piso"; reparto: "turnos" | "zona" };
  /** Meses que se guardan los contactos desde su último mensaje (12 por defecto). */
  conservacionMeses?: number;
  /** Textos guardados que el equipo inserta al escribir a un cliente (documentación, dirección...). */
  respuestasRapidas?: { titulo: string; texto: string }[];
  /** Opcional: recibe un POST JSON por cada visita, aviso y mensaje (Zapier, Make, n8n o el CRM). */
  crmWebhookUrl?: string;
}

/** Planes que vende SuarEx. Qué incluye cada uno: src/planes.ts. */
export type PlanId = "esencial" | "asistente" | "agencia";
/** Plazo de pago del plan (bianual = 2 años). */
export type PlazoId = "mensual" | "anual" | "bianual";

export interface Agencia {
  id: string;
  slug: string;
  nombre: string;
  config: AgenciaConfig;
  modoDemo: boolean;
  activa: boolean;
  emailToken: string;
  whatsappPhoneNumberId: string | null;
  tieneWhatsapp: boolean;
  /** independiente: número solo del asistente · compartido: la agencia lo sigue usando en la app del móvil. */
  whatsappModo: ModoWhatsApp;
  /** Usuario del bot de Telegram conectado (sin @), o null. */
  telegramBot: string | null;
  tieneTelegram: boolean;
  /** Página de Facebook conectada (Messenger) y cuenta de Instagram vinculada, o null. */
  metaPagina: { id: string; nombre: string | null; instagramId: string | null; instagramUsuario: string | null } | null;
  /** Buzón leído por IMAP: email, última revisión y último error. */
  buzon: { usuario: string; revisado: string | null; error: string | null } | null;
  plan: PlanId;
  plazo: PlazoId;
  /** Cuándo empezó el plan actual (se renueva al cambiar de plan). */
  planDesde: string;
  /** Hasta cuándo está pagado (AAAA-MM-DD), si SuarEx lo apunta. */
  planHasta: string | null;
  creadaEn: string;
}

export interface Comercial {
  id: string;
  nombre: string;
  email: string;
  telefono: string;
  zonas: string[];
  activo: boolean;
  /** Calendario externo (Google, Outlook…) conectado: se respetan sus franjas ocupadas. */
  calendario?: { revisado: string | null; error: string | null } | null;
}

/** «retirado»: el propietario lo ha sacado de la venta o del alquiler (en InmoPC, «baja»). */
export const ESTADOS_INMUEBLE = ["disponible", "reservado", "vendido", "alquilado", "retirado"] as const;
export type EstadoInmueble = (typeof ESTADOS_INMUEBLE)[number];

/** Datos de la ficha que el asistente puede consultar («¿tiene calefacción?», «¿hay colegios cerca?»). Todo opcional. */
export interface FichaInmueble {
  /** Estado de conservación: a estrenar, buen estado, para reformar… */
  conservacion?: string;
  /** Obra nueva, segunda mano… */
  situacion?: string;
  /** Año de construcción o antigüedad, como se diga («1998», «10 a 20 años») */
  antiguedad?: string;
  orientacion?: string;
  vistas?: string;
  m2Construidos?: number;
  parcela?: number;
  /** Calidades por apartado: suelo, ventanas, calefacción, climatización, cocina, amueblado… */
  calidades?: Record<string, string>;
  /** Lo que hay cerca: colegios, parques, supermercados, transporte… */
  cerca?: string[];
}

/** Datos internos del inmueble: solo los ve el equipo en el panel, nunca el asistente ni los clientes. */
export interface PrivadoInmueble {
  propietario?: string;
  telefono?: string;
  email?: string;
  /** Cómo llegó a la agencia: boca a boca, web, oficina, portal… */
  captacion?: string;
  /** Fecha de alta en la agencia, como venga («04/03/2024») */
  alta?: string;
  /** Dónde están las llaves o quién las tiene */
  llaves?: string;
  notas?: string;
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
  /** Texto del anuncio: lo que contaría el comercial del inmueble */
  descripcion?: string;
  ficha?: FichaInmueble;
  /** Solo para el equipo (propietario, captación, llaves) */
  privado?: PrivadoInmueble;
  estado: EstadoInmueble;
  /** Cambios de precio, del más antiguo al último (lo lleva el servidor al guardar) */
  historialPrecios?: { precio: number; fecha: string }[];
  /** id del comercial responsable */
  comercial: string;
  /** Enlace al anuncio (web de la agencia o portal) */
  url?: string;
  /** Ids de sus fotos, en orden (se guardan aparte y se sirven en /fotos/<id>.jpg) */
  fotos?: string[];
}

export type Canal = "whatsapp" | "email" | "telegram" | "messenger" | "instagram";
/** Canales de Meta que solo dejan contestar en las 24 h siguientes al último mensaje del contacto. */
export const CANALES_VENTANA_24H: readonly Canal[] = ["whatsapp", "messenger", "instagram"];
export type EstadoLead = "nuevo" | "conversando" | "cualificado" | "visita_agendada" | "humano" | "descartado";

export interface MensajeVisible {
  id: string;
  de: "lead" | "agente" | "comercial" | "sistema";
  canal: Canal;
  texto: string;
  en: string;
  asunto?: string | null;
  plantilla?: string | null;
  /** Fotos que se enviaron con el mensaje */
  adjuntos?: ({ tipo: "foto"; id: string } | { tipo: "archivo"; id: string; mime: string; nombre?: string | null })[] | null;
  /** Id del mensaje en WhatsApp (solo salientes), para cruzarlo con los avisos de entrega. */
  idExterno?: string | null;
  /** Motivo por el que WhatsApp no lo entregó. */
  error?: string | null;
}

/** Lo que busca un contacto, guardado a mano o importado (en InmoPC, una «demanda»). Un contacto puede tener varias. */
export interface BusquedaGuardada {
  id: string;
  operacion: "venta" | "alquiler";
  /** Piso, casa, chalet, local… (se compara con el título del inmueble) */
  tipo?: string;
  precioMax?: number;
  habitacionesMin?: number;
  zonas: string[];
  notas?: string;
  creada: string;
}

export interface Lead {
  id: string;
  nombre?: string | null;
  telefono?: string | null;
  email?: string | null;
  telegramChatId?: string | null;
  /** Id del contacto en la página de Facebook (PSID), si escribe por Messenger. */
  messengerId?: string | null;
  /** Id del contacto en la cuenta de Instagram de la agencia (IGSID). */
  instagramId?: string | null;
  canal: Canal;
  origen: string;
  inmuebleRef?: string | null;
  estado: EstadoLead;
  temperatura?: "caliente" | "templado" | "frio" | null;
  cualificacion: Record<string, string>;
  busquedas?: BusquedaGuardada[];
  notas?: string | null;
  comercialId?: string | null;
  creadoEn: string;
  primeraRespuestaEn?: string | null;
  ultimoMensajeLeadEn?: string | null;
  ultimoMensajeAgenteEn?: string | null;
  seguimientosEnviados: number;
  asuntoEmail?: string | null;
  /** Contacto del chat de prueba del asistente: no sale en listas y no se le envía nada. */
  prueba?: boolean;
  /** Plan Esencial: respuesta sugerida por el asistente, pendiente de que una persona la revise y la envíe. */
  borrador?: string | null;
  borradorEn?: string | null;
  /** WhatsApp compartido: el dueño ha contestado desde el móvil y el asistente calla hasta esta hora. */
  pausaHasta?: string | null;
  mensajes: MensajeVisible[];
}

export type HistorialModelo = Anthropic.Beta.Messages.BetaMessageParam[];

export interface Visita {
  id: string;
  leadId: string;
  ref: string;
  comercialId: string;
  inicio: string;
  fin: string;
  estado: "agendada" | "cancelada";
  /** Lo marca el comercial cuando ya ha pasado: hecha o el cliente no vino. */
  resultado?: "hecha" | "no_vino" | null;
  /** Lo que dijo el cliente después de la visita, y su interés. */
  opinion?: string | null;
  interes?: "alto" | "medio" | "bajo" | "ninguno" | null;
  creadaEn: string;
}

/** Nota del equipo en la ficha de un contacto. */
export interface NotaLead {
  id: string;
  leadId: string;
  autorId: string | null;
  autor: string;
  texto: string;
  en: string;
}

export interface Operacion {
  id: string;
  ref: string;
  tipo: "venta" | "alquiler";
  leadId: string | null;
  /** Quien captó el piso */
  captadorId: string | null;
  /** Quien cerró la operación con el cliente */
  vendedorId: string | null;
  precio: number | null;
  /** AAAA-MM-DD */
  fecha: string;
  notas: string | null;
  creadaEn: string;
}

export interface Aviso {
  id: string;
  comercialId?: string | null;
  leadId: string;
  tipo: "resumen" | "visita" | "humano" | "captacion" | "queja" | "privacidad";
  urgencia: "normal" | "alta";
  texto: string;
  en: string;
}

/** Queja o petición de privacidad (RGPD) de un cliente final hacia la agencia. */
export interface Solicitud {
  id: string;
  leadId: string | null;
  cliente: string | null;
  tipo: "queja" | "privacidad";
  /** Queja: trato, visita, inmueble, otro. Privacidad: acceso, rectificacion, supresion, oposicion, limitacion, portabilidad. */
  categoria: string;
  texto: string;
  sobreComercialId: string | null;
  estado: "abierta" | "resuelta";
  /** Fecha límite legal (privacidad: un mes). */
  plazo: string | null;
  nota: string | null;
  creadaEn: string;
  resueltaEn: string | null;
}

export type Rol = "superadmin" | "admin" | "comercial";

export interface Usuario {
  id: string;
  agenciaId: string | null;
  email: string;
  nombre: string;
  rol: Rol;
  comercialId: string | null;
  /** Tiene su Telegram vinculado al bot de la agencia (avisos y asistente interno). */
  telegramVinculado?: boolean;
  telefono?: string | null;
  /** Puesto que se enseña en su perfil (p. ej. «Comercial senior»). */
  cargo?: string | null;
  /** Cambia cada vez que sube o quita su foto; 0 = sin foto. Sirve para que el navegador no use una copia vieja. */
  fotoVersion?: number;
  /** Tiene activada la verificación en dos pasos (solo se usa para el superadmin). */
  dosPasosActivo?: boolean;
  /** La sesión actual se abrió con el segundo paso. Sin esto, un superadmin no tiene permisos de SuarEx. */
  sesionVerificada?: boolean;
}

/** Un inmueble que encaja con lo que busca un contacto, a la espera de que el equipo lo envíe. */
export interface PropuestaCruce {
  id: string;
  leadId: string;
  ref: string;
  /** nuevo: piso recién dado de alta · bajada: ha bajado de precio · disponible: vuelve a estar libre · manual: lo ha buscado alguien del equipo */
  motivo: "nuevo" | "bajada" | "disponible" | "manual";
  puntos: number;
  razones: string[];
  precio: number | null;
  estado: "pendiente" | "enviada" | "descartada";
  creadaEn: string;
  resueltaEn: string | null;
  resueltaPor: string | null;
}

export type ModoWhatsApp = "independiente" | "compartido";

/** Número de la agenda del WhatsApp compartido y cómo lo ha clasificado la agencia. */
export interface ContactoWhatsApp {
  telefono: string;
  nombre: string | null;
  /** personal: el asistente no le contesta · pendiente: sin clasificar (tampoco) · cliente: normal. */
  estado: "personal" | "pendiente" | "cliente";
  origen: "agenda" | "manual" | "conversacion";
}

/** Número desconocido del WhatsApp compartido que espera a que la agencia diga si es cliente o personal. */
export interface PorRevisarWA {
  telefono: string;
  nombre: string | null;
  mensajes: { texto: string; en: string }[];
  /** personal: la IA dice que no va de inmuebles · contestado: el dueño le contestó desde el móvil. */
  motivo: "personal" | "contestado";
  en: string;
}
