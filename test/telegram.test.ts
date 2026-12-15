import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { entorno } from "../src/config.js";
import { mensajeTelegram } from "../src/canales.js";

const TOKEN = "123456789:AAH-token-de-prueba-largo_xyz";

/** Sustituye fetch para simular la Bot API de Telegram sin salir a internet. */
function capturarTelegram(tc: import("node:test").TestContext, opciones: { markdownFalla?: boolean } = {}) {
  const original = globalThis.fetch;
  const llamadas: { metodo: string; token: string; cuerpo: any }[] = [];
  globalThis.fetch = (async (url: any, init?: any) => {
    const m = String(url).match(/^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/);
    if (!m) return original(url, init);
    const [, token, metodo] = m;
    const cuerpo = JSON.parse(init?.body ?? "{}");
    llamadas.push({ metodo, token, cuerpo });
    const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    if (token !== TOKEN) return new Response(JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" }), { status: 401 });
    if (metodo === "getMe") return ok({ id: 123456789, is_bot: true, first_name: "Brisa", username: "brisa_inmo_bot" });
    if (metodo === "sendMessage" && cuerpo.parse_mode && opciones.markdownFalla) {
      return new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: can't parse entities" }), { status: 400 });
    }
    return ok(true);
  }) as typeof fetch;
  const urlBase = entorno.urlBase;
  entorno.urlBase = "https://inmo.prueba.es";
  tc.after(() => {
    globalThis.fetch = original;
    entorno.urlBase = urlBase;
  });
  return llamadas;
}

function update(chatId: number, mensaje: object) {
  return { update_id: Math.floor(Math.random() * 1e6), message: { message_id: 1, date: 0, chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Marta", last_name: "Gil" }, ...mensaje } };
}

async function conectar(t: Awaited<ReturnType<typeof montar>>, llamadas: ReturnType<typeof capturarTelegram>) {
  const r = await t.pedir("PUT", t.A + "/telegram", { token: TOKEN });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const hook = llamadas.find((l) => l.metodo === "setWebhook")!;
  return { r, url: new URL(hook.cuerpo.url), secreto: hook.cuerpo.secret_token as string };
}

test("telegram: conectar el bot valida el token y registra el webhook", async (tc) => {
  const t = await montar(tc);
  const llamadas = capturarTelegram(tc);

  const malo = await t.pedir("PUT", t.A + "/telegram", { token: "esto no es un token" });
  assert.equal(malo.status, 400);
  const rechazado = await t.pedir("PUT", t.A + "/telegram", { token: "987654321:AAH-otro-token-que-no-existe" });
  assert.equal(rechazado.status, 400);
  assert.match(rechazado.json.error, /no reconoce ese token/);

  const { r, url, secreto } = await conectar(t, llamadas);
  assert.equal(r.json.bot, "brisa_inmo_bot");
  assert.equal(r.json.enlace, "https://t.me/brisa_inmo_bot");
  assert.equal(url.origin, "https://inmo.prueba.es");
  assert.equal(url.pathname, `/webhooks/telegram/${secreto}`);
  assert.ok(secreto.length >= 24);

  const conf = await t.pedir("GET", t.A + "/config");
  assert.equal(conf.json.integraciones.telegramConectado, true);
  assert.equal(conf.json.integraciones.telegramBot, "brisa_inmo_bot");
  assert.doesNotMatch(JSON.stringify(conf.json), /AAH-token/, "el token no vuelve a salir");

  // Reconectar el mismo token conserva la URL; desconectar quita el webhook en Telegram
  await t.pedir("PUT", t.A + "/telegram", { token: TOKEN });
  assert.equal(llamadas.filter((l) => l.metodo === "setWebhook").at(-1)!.cuerpo.secret_token, secreto);
  assert.equal((await t.pedir("DELETE", t.A + "/telegram", {})).status, 200);
  assert.ok(llamadas.some((l) => l.metodo === "deleteWebhook"));
  assert.equal((await t.pedir("GET", t.A + "/config")).json.integraciones.telegramConectado, false);
  assert.equal((await fetch(t.base + url.pathname, { method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secreto }, body: "{}" })).status, 404);
});

test("telegram: un mensaje al bot crea el contacto y el asistente le contesta por Telegram", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Marta, soy el asistente automático. ¿Buscas *compra* o alquiler?" }], [{ texto: "Perfecto, te anoto." }]]);
  const llamadas = capturarTelegram(tc, { markdownFalla: true });
  const { url, secreto } = await conectar(t, llamadas);
  const enviar = (cuerpo: object, cabecera = secreto) =>
    fetch(t.base + url.pathname, { method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": cabecera }, body: JSON.stringify(cuerpo) });

  assert.equal((await enviar(update(555, { text: "hola" }), "otro")).status, 401, "sin el secreto de Telegram no entra");
  assert.equal((await enviar(update(555, { text: "/start" }))).status, 200);
  await t.motor.esperar();

  const [lead] = await t.repo.leads();
  assert.equal(lead.canal, "telegram");
  assert.equal(lead.origen, "telegram");
  assert.equal(lead.telegramChatId, "555");
  assert.equal(lead.nombre, "Marta Gil");
  assert.deepEqual(lead.mensajes.map((m) => [m.de, m.canal, m.texto]), [
    ["lead", "telegram", "Hola"],
    ["agente", "telegram", "Hola Marta, soy el asistente automático. ¿Buscas *compra* o alquiler?"],
  ]);
  // Telegram no pudo con el formato: se reenvía en texto plano al mismo chat
  const envios = llamadas.filter((l) => l.metodo === "sendMessage");
  assert.equal(envios.length, 2);
  assert.equal(envios[0].cuerpo.parse_mode, "Markdown");
  assert.equal(envios[1].cuerpo.parse_mode, undefined);
  assert.equal(envios[1].cuerpo.chat_id, "555");

  // Compartir el teléfono lo guarda en la ficha del mismo contacto
  await enviar(update(555, { contact: { phone_number: "+34611223344", first_name: "Marta" } }));
  await t.motor.esperar();
  const leads = await t.repo.leads();
  assert.equal(leads.length, 1);
  assert.equal(leads[0].telefono, "+34611223344");

  // BAJA: no se le vuelve a escribir
  await enviar(update(555, { text: "BAJA" }));
  await t.motor.esperar();
  assert.equal((await t.repo.lead(lead.id))!.estado, "descartado");
});

test("telegram: la agencia responde a mano por Telegram", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola, ¿en qué te ayudo?" }]]);
  const llamadas = capturarTelegram(tc);
  await conectar(t, llamadas);
  const { leadId } = await t.post(t.A + "/sim/telegram", { chatId: "777", nombre: "Pablo", texto: "Hola" });
  await t.motor.esperar();
  await t.post(`${t.A}/leads/${leadId}/pasar-a-persona`, {});
  await t.post(`${t.A}/leads/${leadId}/responder`, { texto: "Soy Laura, de la agencia. Te llamo luego." });
  await t.motor.esperar();
  const ultimo = llamadas.filter((l) => l.metodo === "sendMessage").at(-1)!;
  assert.equal(ultimo.cuerpo.chat_id, "777");
  assert.equal(ultimo.cuerpo.text, "Soy Laura, de la agencia. Te llamo luego.");
  assert.equal((await t.repo.lead(leadId))!.mensajes.at(-1)!.de, "comercial");
});

test("telegram: lectura de updates", () => {
  assert.equal(mensajeTelegram({ message: { chat: { id: 1, type: "group" }, text: "hola" } }), null, "los grupos se ignoran");
  assert.equal(mensajeTelegram({ edited_message: {} }), null);
  assert.equal(mensajeTelegram(update(1, { text: "/start R-102" }))!.texto, "Hola, me interesa el inmueble R-102");
  assert.match(mensajeTelegram(update(1, { voice: { file_id: "x" } }))!.texto, /tipo voice/);
});

test("telegram: un update reenviado por Telegram solo se procesa una vez", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Marta, ¿qué buscas?" }]]);
  const llamadas = capturarTelegram(tc);
  const { url, secreto } = await conectar(t, llamadas);
  const u = update(777, { text: "Hola, busco piso" });
  for (let i = 0; i < 2; i++) {
    const r = await fetch(t.base + url.pathname, { method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secreto }, body: JSON.stringify(u) });
    assert.equal(r.status, 200);
    await new Promise((res) => setTimeout(res, 50));
    await t.motor.esperar();
  }
  const [lead] = await t.repo.leads();
  assert.equal(lead.mensajes.filter((m) => m.de === "lead").length, 1);
  assert.equal(t.modelo.consumidos(), 1);
});

test("telegram: una foto llega como archivo (la mayor resolución) con su pie como texto", () => {
  const m = mensajeTelegram({ update_id: 1, message: { message_id: 1, chat: { id: 5, type: "private" }, from: { id: 5, first_name: "Ana" }, photo: [{ file_id: "peq" }, { file_id: "grande" }], caption: "Mi nómina" } });
  assert.equal(m?.texto, "Mi nómina");
  assert.deepEqual(m?.archivo, { id: "grande", mime: "image/jpeg" });
  const d = mensajeTelegram({ update_id: 2, message: { message_id: 2, chat: { id: 5, type: "private" }, document: { file_id: "doc", mime_type: "application/pdf", file_name: "contrato.pdf" } } });
  assert.match(d!.texto, /contrato\.pdf/);
  assert.equal(d!.archivo!.mime, "application/pdf");
});
