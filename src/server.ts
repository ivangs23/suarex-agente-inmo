import "./env.js";
import { crearApp } from "./app.js";
import { entorno } from "./config.js";

const { app, motor } = crearApp();
motor.iniciarSeguimientos();

if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
  console.warn("Aviso: no hay ANTHROPIC_API_KEY. Copia .env.example a .env y añade tu clave (o usa `ant auth login`).");
}

app.listen(entorno.puerto, () => {
  console.log(`Demo lista en http://localhost:${entorno.puerto}`);
  console.log(`Modelo: ${entorno.modelo} · WhatsApp real: ${entorno.whatsapp.activo ? "sí" : "no (simulador)"} · Email real: ${entorno.email.activo ? "sí" : "no (simulador)"}`);
});

process.on("SIGINT", () => {
  motor.detener();
  process.exit(0);
});
