import type { DescargarIcs } from "../src/calendarioExterno.js";
import type { ClienteBuzon } from "../src/buzon.js";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { AddressInfo } from "node:net";
import { conectar, migrar } from "../src/db/index.js";
import { crearApp } from "../src/app.js";
import { crearAgenciaDemo } from "../src/semilla.js";
import { modeloFalso, LUNES_10H } from "./ayudas.js";
import { codigoTotp, pasoDe } from "../src/dosPasos.js";

export const CLAVE = "contrasena-larga-1";

/**
 * Por defecto, Postgres en memoria (PGlite). Con TEST_DATABASE_URL=postgres://… cada test usa
 * una base de datos nueva en ese servidor, para probar contra un Postgres real.
 */
async function baseDeDatosDePrueba() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return { db: await conectar("memoria"), borrar: async () => {} };
  const nombre = `prueba_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = await conectar(url);
  await admin.query(`create database ${nombre}`);
  const u = new URL(url);
  u.pathname = "/" + nombre;
  const borrar = async () => {
    await admin.query(`drop database if exists ${nombre} with (force)`);
    await admin.cerrar();
  };
  return { db: await conectar(u.toString()), borrar };
}

/** Levanta la app completa sobre Postgres en memoria, con la agencia demo y un modelo simulado. */
export async function montar(tc: TestContext, guion: Parameters<typeof modeloFalso>[0] = [], extra: { imap?: ClienteBuzon; descargarIcs?: DescargarIcs; descargarFoto?: (url: string) => Promise<Buffer> } = {}) {
  let ahora = LUNES_10H;
  const modelo = modeloFalso(guion);
  const { db, borrar } = await baseDeDatosDePrueba();
  await migrar(db);
  const demo = await crearAgenciaDemo(db);
  const correos: { para: string; asunto: string; texto: string; nombreRemitente: string; responderA?: string }[] = [];
  const correo = async (d: (typeof correos)[number]) => {
    correos.push(d);
    return { simulado: true } as const;
  };
  const { app, motor, agencias, usuarios } = crearApp(db, { llamar: modelo.llamar, ahora: () => ahora, agruparMs: 30, correo: correo as any, imap: extra.imap, descargarIcs: extra.descargarIcs, descargarFoto: extra.descargarFoto });
  const superadmin = await usuarios.crear({ email: "yo@suarex.es", nombre: "SuarEx", contrasena: CLAVE, rol: "superadmin", agenciaId: null });
  // El superadmin de las pruebas tiene la verificación en dos pasos activada con un secreto conocido
  const secretoSuperadmin = (await usuarios.prepararDosPasos(superadmin.id))!;
  await db.query("update usuarios set totp_activo = true where id = $1", [superadmin.id]);
  const codigoSuperadmin = () => codigoTotp(secretoSuperadmin, pasoDe(ahora.getTime()));
  await usuarios.crear({ email: "admin@brisa.es", nombre: "Admin Brisa", contrasena: CLAVE, rol: "admin", agenciaId: demo.id });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function entrar(email: string, contrasena = CLAVE, codigo?: string) {
    if (email === "yo@suarex.es" && codigo === undefined) {
      // Cada código vale una vez: en las pruebas el reloj no avanza, así que se permite repetirlo
      await db.query("update usuarios set totp_ultimo_paso = 0 where id = $1", [superadmin.id]);
      codigo = codigoSuperadmin();
    }
    const r = await fetch(base + "/api/auth/entrar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, contrasena, ...(codigo ? { codigo } : {}) }) });
    if (!r.ok) return null;
    return r.headers.get("set-cookie")!.split(";")[0];
  }
  const cookieAdmin = (await entrar("admin@brisa.es"))!;

  async function pedir(metodo: string, ruta: string, cuerpo?: unknown, cookie = cookieAdmin) {
    const r = await fetch(base + ruta, {
      method: metodo,
      headers: { ...(cuerpo !== undefined ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
    });
    const texto = await r.text();
    let json: any = null;
    try {
      json = JSON.parse(texto);
    } catch {}
    return { status: r.status, json, texto };
  }
  async function post(ruta: string, cuerpo: unknown, cookie = cookieAdmin) {
    const r = await pedir("POST", ruta, cuerpo, cookie);
    assert.ok(r.status < 300, `${ruta} -> ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  }

  tc.after(async () => {
    await motor.esperar();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await db.cerrar();
    await borrar();
  });

  const repo = motor.repo(demo.id);
  const A = `/api/agencias/${demo.id}`;
  return { correos, db, modelo, motor, agencias, usuarios, demo, repo, A, base, entrar, pedir, post, superadmin, secretoSuperadmin, codigoSuperadmin, ahora: () => ahora, mover: (ms: number) => (ahora = new Date(ahora.getTime() + ms)) };
}
