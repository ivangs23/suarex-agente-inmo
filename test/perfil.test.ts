import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";

// JPEG mínimo de 1×1 píxel
const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

test("perfil: cada usuario cambia su nombre, teléfono, cargo y foto", async (tc) => {
  const t = await montar(tc);

  const yo = (await t.pedir("GET", "/api/yo")).json.usuario;
  assert.equal(yo.fotoVersion, 0);
  assert.equal(yo.hash, undefined, "el hash nunca sale del servidor");

  const r = await t.pedir("PATCH", "/api/yo", { nombre: "  Iván Suárez ", telefono: "600 111 222", cargo: "Director", email: "otro@x.es", rol: "superadmin" });
  assert.equal(r.status, 200);
  assert.equal(r.json.nombre, "Iván Suárez");
  assert.equal(r.json.telefono, "600 111 222");
  assert.equal(r.json.cargo, "Director");
  assert.equal(r.json.email, "admin@brisa.es", "el email no se cambia desde el perfil");
  assert.equal(r.json.rol, "admin", "ni el rol");
  assert.equal((await t.pedir("PATCH", "/api/yo", { nombre: "  " })).status, 400);
  assert.equal((await t.pedir("PATCH", "/api/yo", { cargo: "" })).json.cargo, null, "vacío borra el campo");

  // Foto: solo imágenes de verdad
  assert.equal((await t.pedir("PUT", "/api/yo/foto", { foto: "data:image/svg+xml;base64,PHN2Zy8+" })).status, 400);
  assert.equal((await t.pedir("PUT", "/api/yo/foto", { foto: "data:image/png;base64,aG9sYQ==" })).status, 400);
  assert.equal((await t.pedir("GET", "/api/yo/foto")).status, 404);
  const conFoto = await t.pedir("PUT", "/api/yo/foto", { foto: JPEG });
  assert.equal(conFoto.status, 200);
  assert.ok(conFoto.json.fotoVersion > 0);
  const cookie = (await t.entrar("admin@brisa.es"))!;
  const img = await fetch(t.base + "/api/yo/foto", { headers: { Cookie: cookie } });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/jpeg");
  assert.equal(Buffer.from(await img.arrayBuffer()).subarray(0, 2).toString("hex"), "ffd8");
  assert.equal((await fetch(t.base + "/api/yo/foto")).status, 401, "sin sesión no se ve");

  const sin = await t.pedir("DELETE", "/api/yo/foto", {});
  assert.equal(sin.status, 200, sin.texto);
  assert.equal(sin.json.fotoVersion, 0);
  assert.equal((await t.pedir("GET", "/api/yo/foto")).status, 404);
});
