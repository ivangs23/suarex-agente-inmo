// Quita la verificación en dos pasos de una cuenta (por ejemplo, si se pierde el móvil y los
// códigos de recuperación). Solo se puede hacer con acceso al servidor:
//   docker compose -p suarex-inmo exec app npx tsx src/quitarDosPasos.ts tu@email.es
// Cierra todas sus sesiones. Al volver a entrar en /admin se pide activarla otra vez.

import "./env.js";
import { entorno } from "./config.js";
import { conectar, migrar } from "./db/index.js";
import { Usuarios } from "./auth.js";

const email = process.argv[2];
if (!email) {
  console.error("Uso: npx tsx src/quitarDosPasos.ts <email>");
  process.exit(1);
}
const db = await conectar(entorno.baseDatos);
await migrar(db);
const ok = await new Usuarios(db).quitarDosPasos(email);
await db.query("insert into registro_seguridad (email, accion, detalle) values (lower($1), 'dos_pasos_quitada', '{\"desde\":\"servidor\"}'::jsonb)", [email.trim()]).catch(() => {});
console.log(ok ? `Verificación en dos pasos quitada a ${email}. Sus sesiones se han cerrado.` : `No hay ninguna cuenta con el email ${email}`);
await db.cerrar();
