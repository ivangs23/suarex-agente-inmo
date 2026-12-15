import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { entorno } from "../src/config.js";

const TOKEN = "123456789:AAH-token-de-prueba-largo_xyz";

function capturarTelegram(tc: import("node:test").TestContext) {
  const original = globalThis.fetch;
  const llamadas: { metodo: string; cuerpo: any }[] = [];
  globalThis.fetch = (async (url: any, init?: any) => {
    const m = String(url).match(/^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/);
    if (!m) return original(url, init);
    const cuerpo = JSON.parse(init?.body ?? "{}");
    llamadas.push({ metodo: m[2], cuerpo });
    const ok = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    if (m[2] === "getMe") return ok({ id: 123456789, is_bot: true, first_name: "Brisa", username: "brisa_inmo_bot" });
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

test("asistente interno: el equipo vincula su Telegram, consulta, prepara y envía con confirmación", async (tc) => {
  const guion: any[] = [[{ texto: "Hola Ana, ¿qué piso te interesa?" }]];
  const t = await montar(tc, guion);
  const llamadas = capturarTelegram(tc);
  const enviados = (chat: number) => llamadas.filter((l) => l.metodo === "sendMessage" && l.cuerpo.chat_id === String(chat)).map((l) => l.cuerpo.text as string);

  // Un cliente por WhatsApp (simulado)
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "600000001", nombre: "Ana", texto: "Hola" });
  await t.motor.esperar();

  // Sin bot no se puede vincular
  assert.equal((await t.pedir("POST", "/api/yo/telegram", {})).status, 400);

  assert.equal((await t.pedir("PUT", t.A + "/telegram", { token: TOKEN })).status, 200);
  const hook = llamadas.find((l) => l.metodo === "setWebhook")!;
  const secreto = hook.cuerpo.secret_token as string;
  let idUpdate = 0; // Telegram numera cada update; uno repetido es un reintento y se ignora
  const webhook = (chat: number, texto: string) =>
    fetch(`${t.base}/webhooks/telegram/${secreto}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secreto },
      body: JSON.stringify({ update_id: ++idUpdate, message: { message_id: 1, date: 0, chat: { id: chat, type: "private" }, from: { id: chat, first_name: "Equipo" }, text: texto } }),
    });
  const leadsAntes = (await t.repo.leads()).length;

  // Un código inventado no vincula ni crea un contacto
  await webhook(555, "/start equipo-ABCDEF1234");
  await t.motor.esperar();
  assert.match(enviados(555).at(-1)!, /no es válido o ha caducado/);

  // La administradora genera su enlace y lo abre en el móvil
  const cod = await t.post("/api/yo/telegram", {});
  assert.equal(cod.enlace, `https://t.me/brisa_inmo_bot?start=equipo-${cod.codigo}`);
  await webhook(999, `/start equipo-${cod.codigo}`);
  await t.motor.esperar();
  assert.match(enviados(999).at(-1)!, /ya estás vinculado/);
  assert.equal((await t.pedir("GET", "/api/yo/telegram")).json.vinculado, true);
  assert.equal((await t.repo.leads()).length, leadsAntes, "ni el código ni el equipo cuentan como clientes");

  // Consulta: usa herramientas y contesta por el mismo chat
  guion.push([{ herramienta: { nombre: "ver_visitas", entrada: {} } }], [{ texto: "Esta semana no tienes visitas." }]);
  await webhook(999, "¿Qué visitas tengo esta semana?");
  await t.motor.esperar();
  assert.equal(enviados(999).at(-1), "Esta semana no tienes visitas.");
  const peticion = t.modelo.peticiones.at(-1)!;
  assert.match(JSON.stringify(peticion.messages), /No hay visitas agendadas/);
  assert.match(String((peticion.system as any)[0].text), /asistente interno de Inmobiliaria Brisa/);
  // La fecha va con el año: sin él, el modelo buscaba visitas en el año equivocado
  assert.match(String((peticion.system as any)[0].text), /fecha 2026-12-14/);
  assert.match(String((peticion.system as any)[0].text), /- mañana: 2026-12-15/);

  // Prepara un borrador: no se envía nada al cliente todavía
  guion.push([{ herramienta: { nombre: "preparar_mensaje", entrada: { contacto_id: leadId, texto: "Hola Ana, te llamo esta tarde." } } }], [{ texto: "¿Lo envío?" }]);
  await webhook(999, "Dile a Ana que la llamo esta tarde");
  await t.motor.esperar();
  assert.equal(enviados(999).at(-1), "¿Lo envío?");
  assert.ok(!(await t.repo.lead(leadId))!.mensajes.some((m) => m.de === "comercial"));

  // Confirma y se envía: la conversación pasa a la agencia
  const [fila] = await t.db.query("select borradores from chat_interno");
  const borradores = typeof fila.borradores === "string" ? JSON.parse(fila.borradores) : fila.borradores;
  guion.push([{ herramienta: { nombre: "enviar_borrador", entrada: { borrador_id: borradores[0].id } } }], [{ texto: "Enviado." }]);
  await webhook(999, "Sí, envíalo");
  await t.motor.esperar();
  const ana = (await t.repo.lead(leadId))!;
  assert.equal(ana.estado, "humano");
  assert.ok(ana.mensajes.some((m) => m.de === "comercial" && m.texto === "Hola Ana, te llamo esta tarde."));

  // Avisos al momento por Telegram a quien lo tiene vinculado
  await t.repo.crearAviso({ leadId, tipo: "humano", urgencia: "alta", texto: "Quiere negociar el precio", comercialId: null });
  await t.motor.esperar();
  assert.match(enviados(999).at(-1)!, /Te necesita: Ana[\s\S]*Quiere negociar el precio/);

  // Desvincular desde el chat
  await webhook(999, "/desvincular");
  await t.motor.esperar();
  assert.equal((await t.pedir("GET", "/api/yo/telegram")).json.vinculado, false);
});
