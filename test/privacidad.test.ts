import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { promptSistema } from "../src/prompt.js";

test("privacidad: cada agencia tiene su página pública con sus datos y el asistente la enlaza", async (tc) => {
  const t = await montar(tc);
  const r = await fetch(t.base + "/privacidad/demo");
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Inmobiliaria Brisa Mediterránea, S\.L\./, "responsable: la agencia");
  assert.match(html, /B00000000/);
  assert.match(html, /SuarEx Soluciones Digitales/, "SuarEx como encargado");
  assert.match(html, /Anthropic/);
  assert.match(html, /12 meses/);
  assert.match(html, /aepd\.es/);
  assert.doesNotMatch(html, /Telegram Messenger/, "sin bot conectado no se menciona Telegram");
  assert.equal((await fetch(t.base + "/privacidad/no-existe")).status, 404);

  // Los datos se escapan: nada de HTML inyectado desde la configuración
  const conf = (await t.pedir("GET", t.A + "/config")).json.config;
  conf.legal.titular = "<script>alert(1)</script>";
  conf.conservacionMeses = 6;
  assert.equal((await t.pedir("PUT", t.A + "/config", { nombre: "Inmobiliaria Brisa Mediterránea", config: conf })).status, 200);
  const html2 = await (await fetch(t.base + "/privacidad/demo")).text();
  assert.doesNotMatch(html2, /<script>alert/);
  assert.match(html2, /6 meses/);

  const ag = (await t.agencias.porId(t.demo.id))!;
  assert.match(promptSistema(ag, [], []), /política en http:\/\/[^ ]+\/privacidad\/demo/);
});

test("privacidad: borrar un contacto (derecho de supresión) y conservación automática", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola" }], [{ texto: "Hola" }]]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "600000001", nombre: "Ana", texto: "Hola" });
  await t.motor.esperar();

  // Un administrador borra el contacto con todo lo suyo
  assert.equal((await t.pedir("DELETE", `${t.A}/leads/${leadId}`, {})).status, 200);
  assert.equal(await t.repo.lead(leadId), undefined);
  assert.equal((await t.pedir("DELETE", `${t.A}/leads/${leadId}`, {})).status, 404);

  // Conservación: un contacto sin actividad desde hace más de 12 meses se borra solo
  const { leadId: viejo } = await t.post(t.A + "/sim/whatsapp", { telefono: "600000002", nombre: "Luis", texto: "Hola" });
  await t.motor.esperar();
  assert.equal(await t.motor.purgarAntiguos(true), 0, "reciente: se queda");
  t.mover(13 * 30 * 24 * 3_600_000);
  assert.equal(await t.motor.purgarAntiguos(true), 1);
  assert.equal(await t.repo.lead(viejo), undefined);
});
