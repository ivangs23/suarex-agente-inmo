import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";

const tokenDe = (texto: string) => /\/contrasena#([\w-]+)/.exec(texto)![1];

test("recuperar la contraseña: enlace por email, de un solo uso y sin revelar quién tiene cuenta", async (tc) => {
  const t = await montar(tc);
  const sinCuenta = await t.pedir("POST", "/api/auth/recuperar", { email: "nadie@x.es" }, "");
  assert.equal(sinCuenta.status, 200, "misma respuesta tenga o no cuenta");
  assert.equal(t.correos.length, 0);

  assert.equal((await t.pedir("POST", "/api/auth/recuperar", { email: " ADMIN@brisa.es " }, "")).status, 200);
  assert.equal(t.correos.length, 1);
  assert.equal(t.correos[0].para, "admin@brisa.es");
  const token = tokenDe(t.correos[0].texto);

  assert.deepEqual((await t.pedir("POST", "/api/auth/enlace", { token }, "")).json, { motivo: "recuperar", email: "admin@brisa.es", nombre: "Admin Brisa" });
  assert.equal((await t.pedir("POST", "/api/auth/contrasena-nueva", { token, contrasena: "corta" }, "")).status, 400);
  const r = await fetch(t.base + "/api/auth/contrasena-nueva", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, contrasena: "otra-clave-larga-2" }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get("set-cookie")!.split(";")[0];
  assert.equal((await t.pedir("GET", "/api/yo", undefined, cookie)).json.usuario.email, "admin@brisa.es", "entra directamente");

  assert.equal((await t.pedir("POST", "/api/auth/contrasena-nueva", { token, contrasena: "otra-clave-larga-3" }, "")).status, 400, "solo sirve una vez");
  assert.equal(await t.entrar("admin@brisa.es"), null, "la vieja ya no vale");
  assert.ok(await t.entrar("admin@brisa.es", "otra-clave-larga-2"));
  assert.equal((await t.pedir("GET", "/api/yo")).status, 401, "las sesiones de antes se cierran");
});

test("el enlace de recuperar caduca en una hora y uno nuevo anula el anterior", async (tc) => {
  const t = await montar(tc);
  await t.pedir("POST", "/api/auth/recuperar", { email: "admin@brisa.es" }, "");
  const viejo = tokenDe(t.correos[0].texto);
  await t.pedir("POST", "/api/auth/recuperar", { email: "admin@brisa.es" }, "");
  const nuevo = tokenDe(t.correos[1].texto);
  assert.equal((await t.pedir("POST", "/api/auth/enlace", { token: viejo }, "")).status, 404);
  t.mover(61 * 60_000);
  assert.equal((await t.pedir("POST", "/api/auth/enlace", { token: nuevo }, "")).status, 404);
});

test("demasiadas peticiones de recuperar desde la misma IP se frenan", async (tc) => {
  const t = await montar(tc);
  for (let i = 0; i < 5; i++) assert.equal((await t.pedir("POST", "/api/auth/recuperar", { email: "x@x.es" }, "")).status, 200);
  assert.equal((await t.pedir("POST", "/api/auth/recuperar", { email: "x@x.es" }, "")).status, 429);
});

test("invitar a un usuario: sin contraseña inicial le llega un enlace para ponerla", async (tc) => {
  const t = await montar(tc);
  const u = await t.post(`${t.A}/usuarios`, { email: "pepe@brisa.es", nombre: "Pepe Ruiz", rol: "comercial" });
  assert.deepEqual(u.invitacion, { enviada: true });
  const correo = t.correos.at(-1)!;
  assert.equal(correo.para, "pepe@brisa.es");
  assert.match(correo.texto, /Admin Brisa te ha dado acceso al panel de Inmobiliaria Brisa Mediterránea/);
  const token = tokenDe(correo.texto);
  assert.equal((await t.pedir("POST", "/api/auth/enlace", { token }, "")).json.motivo, "invitacion");
  t.mover(71 * 3_600_000);
  assert.equal((await t.pedir("POST", "/api/auth/contrasena-nueva", { token, contrasena: "mi-clave-de-pepe" }, "")).status, 200, "dura 3 días");
  assert.ok(await t.entrar("pepe@brisa.es", "mi-clave-de-pepe"));

  // El administrador puede reenviarle un enlace
  const r = await t.post(`${t.A}/usuarios/${u.id}/enlace`, {});
  assert.deepEqual(r, { enviada: true });
  assert.equal(t.correos.at(-1)!.para, "pepe@brisa.es");

  // Con contraseña inicial no se manda nada
  const n = t.correos.length;
  const v = await t.post(`${t.A}/usuarios`, { email: "luis@brisa.es", nombre: "Luis", contrasena: "clave-inicial-luis", rol: "comercial" });
  assert.equal(v.invitacion, null);
  assert.equal(t.correos.length, n);
});
