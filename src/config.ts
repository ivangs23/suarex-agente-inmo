/** Configuración de la instalación (no de cada agencia: eso vive en la base de datos). */
export const entorno = {
  puerto: Number(process.env.PORT ?? 3000),
  urlBase: process.env.URL_BASE ?? `http://localhost:${process.env.PORT ?? 3000}`,
  baseDatos: process.env.DATABASE_URL ?? "pglite:./datos/pglite",
  modelo: process.env.CLAUDE_MODEL ?? "claude-opus-5-5",
  /** Para tareas cortas y baratas, como decidir si un mensaje va de inmuebles. */
  modeloRapido: process.env.CLAUDE_MODEL_RAPIDO ?? "claude-haiku-5-5",
  esfuerzo: (process.env.CLAUDE_EFFORT ?? "low") as "low" | "medium" | "high",
  // Espera para agrupar varios mensajes seguidos del mismo contacto antes de responder
  agruparMs: Number(process.env.AGRUPAR_MS ?? 3000),
  // Multiplica los tiempos de seguimiento (0.0005 = minutos en ~30 ms) para enseñarlo en vivo
  escalaSeguimientos: Number(process.env.ESCALA_SEGUIMIENTOS ?? 1),
  superadmin: {
    email: process.env.SUPERADMIN_EMAIL ?? "",
    contrasena: process.env.SUPERADMIN_PASSWORD ?? "",
  },
  // Datos de SuarEx como encargado del tratamiento (salen en la política de privacidad de cada agencia)
  suarex: {
    nombreComercial: process.env.SUAREX_NOMBRE_COMERCIAL ?? "SuarEx Soluciones Digitales",
    titular: process.env.SUAREX_TITULAR ?? "",
    nif: process.env.SUAREX_NIF ?? "",
    direccion: process.env.SUAREX_DIRECCION ?? "",
    email: process.env.SUAREX_EMAIL ?? "",
  },
  whatsapp: {
    // De la app de Meta de SuarEx: sirve para todas las agencias
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN ?? "",
    appSecret: process.env.WHATSAPP_APP_SECRET ?? "",
    // Embedded Signup: ID de la app de Meta y de la configuración de «Inicio de sesión con Facebook para empresas»
    appId: process.env.META_APP_ID ?? "",
    configId: process.env.META_ES_CONFIG_ID ?? "",
    // Configuración de «Inicio de sesión con Facebook para empresas» para conectar Messenger e Instagram
    // (opcional: sin ella se piden los permisos directamente)
    loginConfigId: process.env.META_LOGIN_CONFIG_ID ?? "",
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
    // Si se define, cada agencia recibe en <token>@este-dominio y se usa como Reply-To
    dominioEntrante: process.env.EMAIL_DOMINIO_ENTRANTE ?? "",
    // «HTTP webhook signing key» de Mailgun: con ella solo se aceptan emails entrantes firmados por Mailgun
    mailgunClave: process.env.MAILGUN_SIGNING_KEY ?? "",
  },
};
