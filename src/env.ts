// Carga .env si existe (Node 21.7+). Se importa antes que nada en server.ts.
import fs from "node:fs";
if (fs.existsSync(".env")) process.loadEnvFile(".env");
