import "./env.js";
import { crearApp } from "./app.js";
import { entorno } from "./config.js";
import { conectar, migrar } from "./db/index.js";
import { Usuarios } from "./auth.js";
import { Agencias } from "./agencias.js";
import { crearAgenciaDemo } from "./semilla.js";

if (process.env.NODE_ENV === "production") {
  const faltan = ["CLAVE_CIFRADO", "URL_BASE", "DATABASE_URL"].filter((k) => !process.env[k]);
  if (faltan.length) {
    console.error(`En producción faltan estas variables: ${faltan.join(", ")}`);
    process.exit(1);
  }
  if (!entorno.whatsapp.appSecret) console.warn("Aviso: sin WHATSAPP_APP_SECRET se rechazan todos los webhooks de WhatsApp.");
  if (entorno.email.dominioEntrante && !entorno.email.mailgunClave) console.warn("Aviso: sin MAILGUN_SIGNING_KEY no se comprueba que el email entrante venga de Mailgun.");
}

const db = await conectar(entorno.baseDatos);
await migrar(db);

// Primer arranque: crea el superadmin de SuarEx y la agencia de demostración
const usuarios = new Usuarios(db);
if (!(await usuarios.hayAlgunSuperadmin())) {
  if (!entorno.superadmin.email || !entorno.superadmin.contrasena) {
    console.error("Primer arranque: define SUPERADMIN_EMAIL y SUPERADMIN_PASSWORD en .env para crear tu usuario.");
    process.exit(1);
  }
  await usuarios.crear({ email: entorno.superadmin.email, nombre: "SuarEx", contrasena: entorno.superadmin.contrasena, rol: "superadmin", agenciaId: null });
  console.log(`Superadmin creado: ${entorno.superadmin.email}`);
}
if (!(await new Agencias(db).listar()).length) {
  await crearAgenciaDemo(db);
  console.log("Agencia de demostración creada (Inmobiliaria Brisa Mediterránea, modo demo).");
}

const { app, motor } = crearApp(db);
motor.iniciarSeguimientos();

if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
  console.warn("Aviso: no hay ANTHROPIC_API_KEY. Añádela en .env (o usa `ant auth login`).");
}

const servidor = app.listen(entorno.puerto, () => {
  console.log(`SuarEx · agente inmobiliario en ${entorno.urlBase}`);
  console.log(`Modelo: ${entorno.modelo} · Base de datos: ${entorno.baseDatos.startsWith("pglite") ? "local (PGlite)" : "Postgres"} · Email real: ${entorno.email.activo ? "sí" : "no"}`);
});

async function apagar() {
  motor.detener();
  servidor.close();
  await motor.esperar().catch(() => undefined);
  await db.cerrar();
  process.exit(0);
}
process.on("SIGINT", apagar);
process.on("SIGTERM", apagar);
