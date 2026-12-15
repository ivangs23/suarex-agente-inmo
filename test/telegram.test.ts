import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { montar, CLAVE } from "./montaje.js";
import { mensajeTelegram, textoTelegram } from "../src/canales.js";

const TOKEN = "123456789:AAH-token-de-prueba-para-el-bot-de-brisa";

/** Telegram falso: responde a getMe, setWebhook, deleteWebhook y sendMessage y guarda cada llamada. */
async function telegramFalso(tc: Parameters<typeof montar>[0]) {
  const llamadas: { token: string; metodo: string; cuerpo: any }[] = [];
  const server = http.createServer((req, res) => {
    let datos = "";
    req.on("data", (c) => (datos += c));
    req.on("end", () => {
      const [, bot, metodo] = req.url!.match(/^\/bot([^/]+)\/(\w+)$/) ?? [];
      const token = bot ?? "";
      llamadas.push({ token, metodo, cuerpo: datos ? JSON.parse(datos) : {} });
      res.setHeader("Content-Type", "application/json");
      if (!token.startsWith("123456789:")) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ ok: false, description: "Unauthorized" }));
      }
      const result = metodo === "getMe" ? { id: 123456789, is_bot: true, first_name: "Brisa", username: "BrisaInmoBot" } : true;
      res.end(JSON.stringify({ ok: true, result }));
    });
  });
  server.listen(0);
  const anterior = process.env.TELEGRAM_API_URL;
  process.env.TELEGRAM_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tc.after(async () => {
    if (anterior === undefined) delete process.env.TELEGRAM_API_URL;
    else process.env.TELEGRAM_API_URL = anterior;
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  return llamadas;
}

test("lee los mensajes de Telegram: texto, /start, contacto y solo chats privados", () => {
  const privado = (m: object) => ({ update_id: 1, message: { message_id: 1, chat: { id: 555, type: "private" }, from: { first_name: "Ana", last_name: "Pérez" }, ...m } });
  assert.deepEqual(mensajeTelegram(privado({ text: "¿Sigue libre el ático?" })), { chatId: "555", nombre: "Ana Pérez", texto: "¿Sigue libre el ático?" });
  assert.equal(mensajeTelegram(privado({ text: "/start" }))!.texto, "Hola");
  assert.equal(mensajeTelegram(privado({ contact: { phone_number: "+34611223344" } }))!.texto, "Mi teléfono es +34611223344");
  assert.match(mensajeTelegram(privado({ voice: {} }))!.texto, /voice/);
  assert.equal(mensajeTelegram({ message: { chat: { id: -1, type: "group" }, text: "hola" } }), null);
  assert.equal(mensajeTelegram({ edited_message: {} }), null);
});

test("pasa la negrita de WhatsApp a HTML de Telegram y escapa el resto", () => {
  assert.equal(textoTelegram("Tu visita a *Ático en Ruzafa* el *martes*."), "Tu visita a <b>Ático en Ruzafa</b> el <b>martes</b>.");
  assert.equal(textoTelegram("Precio < 200.000 € & sin *cerrar"), "Precio &lt; 200.000 € &amp; sin *cerrar");
});

test("conectar un bot y conversar por Telegram", async (tc) => {
  const llamadas = await telegramFalso(tc);
  const t = await montar(tc, [[{ texto: "¡Hola Ana! Soy Lucía, el asistente automático de Inmobiliaria Brisa. ¿Buscas *comprar* o alquilar?" }]]);

  // Token con formato incorrecto o que Telegram rechaza
  assert.equal((await t.pedir("PUT", `${t.A}/telegram`, { token: "hola" })).status, 400);
  assert.equal((await t.pedir("PUT", `${t.A}/telegram`, { token: "999:AAH-token-que-telegram-no-conoce-de-nada" })).status, 400);

  const r = await t.pedir("PUT", `${t.A}/telegram`, { token: TOKEN });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.bot, "BrisaInmoBot");
  assert.equal(r.json.enlace, "https://t.me/BrisaInmoBot");

  const alta = llamadas.find((l) => l.metodo === "setWebhook")!;
  assert.equal(alta.token, TOKEN);
  const ruta = new URL(alta.cuerpo.url).pathname;
  assert.match(ruta, /^\/webhooks\/telegram\/[\w-]{20,}$/);
  assert.ok(alta.cuerpo.secret_token.length >= 24);

  // El token no sale nunca del servidor
  const conf = await t.pedir("GET", `${t.A}/config`);
  assert.equal(conf.json.integraciones.telegramBot, "BrisaInmoBot");
  assert.doesNotMatch(JSON.stringify(conf.json), /AAH-token/);

  // Otra agencia no puede usar el mismo bot
  const otra = await t.agencias.crear({ nombre: "Otra" });
  await t.usuarios.crear({ email: "otra@x.es", nombre: "Otra", contrasena: CLAVE, rol: "admin", agenciaId: otra.id });
  const cookieOtra = (await t.entrar("otra@x.es"))!;
  assert.equal((await t.pedir("PUT", `/api/agencias/${otra.id}/telegram`, { token: TOKEN }, cookieOtra)).status, 409);

  // Webhook: sin el secreto o con una URL inventada no entra nada
  const update = { update_id: 10, message: { message_id: 1, chat: { id: 555, type: "private" }, from: { first_name: "Ana" }, text: "Hola, ¿sigue disponible el ático?" } };
  const enviarUpdate = (secreto: string | null, r2 = ruta) =>
    fetch(t.base + r2, { method: "POST", headers: { "Content-Type": "application/json", ...(secreto ? { "X-Telegram-Bot-Api-Secret-Token": secreto } : {}) }, body: JSON.stringify(update) });
  assert.equal((await enviarUpdate(null)).status, 401);
  assert.equal((await enviarUpdate("otro-secreto")).status, 401);
  assert.equal((await enviarUpdate(alta.cuerpo.secret_token, "/webhooks/telegram/inventado")).status, 404);

  assert.equal((await enviarUpdate(alta.cuerpo.secret_token)).status, 200);
  await new Promise((r) => setTimeout(r, 50));
  await t.motor.esperar();

  const leads = await t.repo.leads();
  const lead = leads.find((l) => l.canal === "telegram")!;
  assert.ok(lead, "se crea el contacto");
  assert.equal(lead.nombre, "Ana");
  assert.equal(lead.telegramChatId, "555");
  assert.equal(lead.origen, "telegram");
  assert.deepEqual(lead.mensajes.map((m) => [m.de, m.canal]), [["lead", "telegram"], ["agente", "telegram"]]);

  const envio = llamadas.find((l) => l.metodo === "sendMessage")!;
  assert.equal(envio.cuerpo.chat_id, "555");
  assert.equal(envio.cuerpo.parse_mode, "HTML");
  assert.match(envio.cuerpo.text, /<b>comprar<\/b>/);

  // El segundo mensaje del mismo chat va al mismo contacto
  await t.repo.actualizarLead(lead.id, { estado: "humano" });
  await enviarUpdate(alta.cuerpo.secret_token);
  await new Promise((r) => setTimeout(r, 50));
  await t.motor.esperar();
  assert.equal((await t.repo.leads()).filter((l) => l.canal === "telegram").length, 1);

  // Una persona de la agencia contesta por Telegram desde el panel
  await t.post(`${t.A}/leads/${lead.id}/responder`, { texto: "Hola Ana, soy Marta. Te llamo ahora." });
  const respuesta = llamadas.filter((l) => l.metodo === "sendMessage").at(-1)!;
  assert.equal(respuesta.cuerpo.text, "Hola Ana, soy Marta. Te llamo ahora.");

  // Desconectar borra el webhook y la URL deja de existir
  const borrado = await t.pedir("DELETE", `${t.A}/telegram`, {});
  assert.equal(borrado.status, 200, JSON.stringify(borrado.json));
  assert.ok(llamadas.some((l) => l.metodo === "deleteWebhook"));
  assert.equal((await enviarUpdate(alta.cuerpo.secret_token)).status, 404);
  assert.equal((await t.pedir("GET", `${t.A}/config`)).json.integraciones.telegramBot, null);
});
