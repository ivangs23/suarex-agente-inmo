import { test } from "node:test";
import assert from "node:assert/strict";
import { huecosLibres } from "../src/calendario.js";
import { LUNES_10H } from "./ayudas.js";
import { montar } from "./montaje.js";

type T = Awaited<ReturnType<typeof montar>>;

async function idMarta(t: T) {
  return (await t.repo.comerciales()).find((c) => c.nombre === "Marta Ruiz")!.id;
}

/** WhatsApp real (simulado con fetch): los textos salen con un id; las plantillas pueden fallar. */
function simularMeta(tc: import("node:test").TestContext, opciones: { plantillaFalla?: boolean } = {}) {
  const original = globalThis.fetch;
  const enviados: any[] = [];
  globalThis.fetch = (async (url: any, init?: any) => {
    if (!String(url).startsWith("https://graph.facebook.com/")) return original(url, init);
    const cuerpo = JSON.parse(init.body);
    if (cuerpo.type === "template" && opciones.plantillaFalla) {
      return new Response(JSON.stringify({ error: { message: "Template name does not exist in the translation" } }), { status: 400 });
    }
    enviados.push(cuerpo);
    return new Response(JSON.stringify({ messages: [{ id: `wamid.out${enviados.length}` }] }), { status: 200 });
  }) as typeof fetch;
  tc.after(() => {
    globalThis.fetch = original;
  });
  return enviados;
}

async function webhookWhatsApp(t: T, value: object) {
  const payload = { entry: [{ changes: [{ value: { metadata: { phone_number_id: "111" }, ...value } }] }] };
  const r = await fetch(t.base + "/webhooks/whatsapp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 100));
  await t.motor.esperar();
}

test("E1: el cliente cambia la hora por chat y queda una sola visita; también puede cancelarla", async (tc) => {
  const guion: Parameters<typeof montar>[1] = [];
  const t = await montar(tc, guion);
  const huecos = huecosLibres(t.demo.config, await idMarta(t), [], LUNES_10H);
  guion.push(
    [{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: huecos[0].inicio } } }],
    [{ texto: "Reservado." }],
    // El cliente pide otra hora: el modelo primero intenta agendar otra vez (se lo impide) y luego cambia
    [{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: huecos[2].inicio } } }],
    [{ herramienta: { nombre: "cambiar_visita", entrada: { inicio: huecos[2].inicio } } }],
    [{ texto: "Cambiada." }],
    [{ herramienta: { nombre: "cancelar_visita", entrada: { motivo: "Ya ha encontrado piso" } } }],
    [{ texto: "Cancelada, gracias por avisar." }],
  );
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "612000111", nombre: "Laura", texto: "Quiero ver el BM-101" });
  await t.motor.esperar();
  await t.post(t.A + "/sim/whatsapp", { telefono: "612000111", texto: "Mejor otro día, ¿puede ser?" });
  await t.motor.esperar();

  const errorAgendar = (t.modelo.peticiones[3].messages.at(-1)!.content as any[])[0];
  assert.equal(errorAgendar.is_error, true);
  assert.match(errorAgendar.content, /cambiar_visita/);
  let activas = (await t.repo.visitas()).filter((v) => v.leadId === leadId && v.estado === "agendada");
  assert.equal(activas.length, 1, "no se duplica la visita");
  assert.equal(activas[0].inicio, huecos[2].inicio);
  assert.ok((await t.repo.avisos()).some((a) => /Visita cambiada por el cliente/.test(a.texto)));

  await t.post(t.A + "/sim/whatsapp", { telefono: "612000111", texto: "Al final no voy, ya tengo piso" });
  await t.motor.esperar();
  activas = (await t.repo.visitas()).filter((v) => v.leadId === leadId && v.estado === "agendada");
  assert.equal(activas.length, 0);
  assert.ok((await t.repo.avisos()).some((a) => /Visita cancelada por el cliente.*Ya ha encontrado piso/.test(a.texto)));
});

test("E2: quien se dio de baja y vuelve a escribir recibe respuesta y el equipo se entera", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola" }], [{ texto: "¡Hola de nuevo! Cuéntame." }]]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "611000000", nombre: "Pepe", texto: "Hola" });
  await t.motor.esperar();
  await t.post(t.A + "/sim/whatsapp", { telefono: "611000000", texto: "BAJA" });
  await t.motor.esperar();
  assert.equal((await t.repo.lead(leadId))!.estado, "descartado");

  await t.post(t.A + "/sim/whatsapp", { telefono: "611000000", texto: "Perdona, ¿sigue libre el ático?" });
  await t.motor.esperar();
  assert.equal((await t.repo.leads()).length, 1, "retoma su ficha, no crea un contacto duplicado");
  const lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.estado, "conversando");
  assert.equal(lead.mensajes.at(-1)!.texto, "¡Hola de nuevo! Cuéntame.");
  assert.ok((await t.repo.avisos()).some((a) => /Vuelve a escribir Pepe/.test(a.texto)));
  assert.match(JSON.stringify(t.modelo.peticiones[1].messages), /vuelve a escribir por su cuenta/);
});

test("E3: si Meta rechaza la plantilla de un contacto, los demás seguimientos salen y el comercial lo sabe", async (tc) => {
  simularMeta(tc, { plantillaFalla: true });
  const t = await montar(tc, [
    [{ texto: "Hola, te escribo..." }], // respuesta al WhatsApp
    [{ texto: "Hola, te cuento..." }], // respuesta al email
    [{ texto: "¿Pudiste ver la info?" }], // seguimiento por email
  ]);
  await t.agencias.guardarWhatsApp(t.demo.id, { phoneNumberId: "111", token: "token" });
  const { leadId: wa } = await t.post(t.A + "/sim/whatsapp", { telefono: "699000111", nombre: "Rosa", texto: "Hola" });
  await t.motor.esperar();
  await t.post(t.A + "/sim/email", { de: "ana@example.com", nombre: "Ana", asunto: "Consulta", texto: "Info del ático" });
  await t.motor.esperar();

  t.mover(25 * 3_600_000);
  await t.motor.seguimientosTodas(); // no lanza
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 3, "el seguimiento por email sale aunque el de WhatsApp falle");
  const aviso = (await t.repo.avisos()).find((a) => a.leadId === wa && /No se ha podido enviar el seguimiento/.test(a.texto));
  assert.ok(aviso, "el comercial recibe un aviso");
  assert.equal(aviso!.urgencia, "alta");
  const [inc] = await t.db.query("select titulo from incidencias where agencia_id = $1", [t.demo.id]);
  assert.match(inc.titulo, /WhatsApp rechaza/);
});

test("E4: el mismo mensaje de WhatsApp reenviado por Meta solo se procesa una vez", async (tc) => {
  simularMeta(tc);
  const t = await montar(tc, [[{ texto: "Hola, soy el asistente" }]]);
  await t.agencias.guardarWhatsApp(t.demo.id, { phoneNumberId: "111", token: "token" });
  const value = { contacts: [{ wa_id: "34655000111", profile: { name: "Rafa" } }], messages: [{ from: "34655000111", id: "wamid.1", type: "text", text: { body: "Hola" } }] };
  await webhookWhatsApp(t, value);
  await webhookWhatsApp(t, value);
  const [lead] = await t.repo.leads();
  assert.equal(lead.mensajes.filter((m) => m.de === "lead").length, 1);
  assert.equal(t.modelo.consumidos(), 1);
});

test("WhatsApp no entregado: se marca en el chat y se avisa al comercial", async (tc) => {
  simularMeta(tc);
  const t = await montar(tc, [[{ texto: "Hola Rafa, ¿qué buscas?" }]]);
  await t.agencias.guardarWhatsApp(t.demo.id, { phoneNumberId: "111", token: "token" });
  await webhookWhatsApp(t, { contacts: [{ wa_id: "34655000111", profile: { name: "Rafa" } }], messages: [{ from: "34655000111", id: "wamid.in1", type: "text", text: { body: "Hola" } }] });
  // Meta avisa de que la respuesta (wamid.out1) no llegó
  await webhookWhatsApp(t, {
    statuses: [{ id: "wamid.out1", status: "failed", recipient_id: "34655000111", errors: [{ code: 131026, title: "Message undeliverable", error_data: { details: "El número no tiene WhatsApp" } }] }],
  });
  // Un estado de otro mensaje o ya entregado no cambia nada
  await webhookWhatsApp(t, { statuses: [{ id: "wamid.otro", status: "delivered", recipient_id: "34655000111" }] });

  const { json: estado } = await t.pedir("GET", t.A + "/estado");
  const { json } = await t.pedir("GET", `${t.A}/leads/${estado.leads[0].id}`);
  const respuesta = json.mensajes.find((m: any) => m.de === "agente");
  assert.equal(respuesta.error, "El número no tiene WhatsApp");
  const avisos = (await t.repo.avisos()).filter((a) => /no ha entregado/.test(a.texto));
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].texto, /Rafa.*El número no tiene WhatsApp/);
});
