import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { montar } from "./montaje.js";
import { entorno } from "../src/config.js";

const TOKEN = "EAAG-token-compartido";
const PHONE = "1234567890123";
const WABA = "9876543210987";
const SECRETO = "secreto-app";

const MAMA = "34600111222";
const CLIENTE = "34600333444";
const PROVEEDOR = "34600555666";
const DESCONOCIDO = "34699000000";

/** Simula la Graph API de Meta: alta, agenda (smb_app_data) y envío de mensajes. */
function simularMeta(tc: import("node:test").TestContext, opciones: { agendaFalla?: boolean } = {}) {
  const original = globalThis.fetch;
  const llamadas: { metodo: string; ruta: string; cuerpo: any }[] = [];
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = new URL(String(url));
    if (u.hostname !== "graph.facebook.com") return original(url, init);
    const ruta = u.pathname.replace(/^\/v[\d.]+\//, "");
    const metodo = init?.method ?? "GET";
    const cuerpo = init?.body ? JSON.parse(init.body) : undefined;
    llamadas.push({ metodo, ruta, cuerpo });
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status });
    if (ruta === "oauth/access_token") return json({ access_token: TOKEN });
    if (ruta === PHONE && metodo === "GET") return json({ display_phone_number: "+34 600 000 000", verified_name: "Brisa Inmobiliaria" });
    if (ruta === `${WABA}/subscribed_apps`) return json({ success: true });
    if (ruta === `${PHONE}/register`) return json({ success: true });
    if (ruta === `${PHONE}/smb_app_data`) return opciones.agendaFalla ? json({ error: { message: "Fuera de plazo" } }, 400) : json({ success: true });
    if (ruta === `${PHONE}/messages`) return json({ messages: [{ id: `wamid.out${llamadas.length}` }] });
    return json({ error: { message: `ruta no simulada: ${metodo} ${ruta}` } }, 404);
  }) as typeof fetch;
  const antes = { ...entorno.whatsapp };
  Object.assign(entorno.whatsapp, { appId: "111", configId: "222", appSecret: SECRETO });
  tc.after(() => {
    globalThis.fetch = original;
    Object.assign(entorno.whatsapp, antes);
  });
  return llamadas;
}

async function webhook(t: Awaited<ReturnType<typeof montar>>, payload: unknown) {
  const cuerpo = JSON.stringify(payload);
  const firma = "sha256=" + crypto.createHmac("sha256", SECRETO).update(cuerpo).digest("hex");
  const r = await fetch(t.base + "/webhooks/whatsapp", { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": firma }, body: cuerpo });
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 100));
  await t.motor.esperar();
}

const mensaje = (de: string, texto: string, id: string) => ({
  object: "whatsapp_business_account",
  entry: [{ id: WABA, changes: [{ field: "messages", value: { metadata: { phone_number_id: PHONE }, contacts: [{ wa_id: de, profile: { name: "Alguien" } }], messages: [{ from: de, id, type: "text", text: { body: texto } }] } }] }],
});

const agenda = (contactos: { tel: string; nombre: string; accion?: string }[]) => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: WABA,
      changes: [
        {
          field: "smb_app_state_sync",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "34600000000", phone_number_id: PHONE },
            state_sync: contactos.map((c) => ({ type: "contact", contact: { full_name: c.nombre, first_name: c.nombre.split(" ")[0], phone_number: c.tel }, action: c.accion ?? "add", metadata: { timestamp: "1734530000" } })),
          },
        },
      ],
    },
  ],
});

test("whatsapp compartido: el alta en coexistencia no registra el número y pide la agenda", async (tc) => {
  const t = await montar(tc);
  const llamadas = simularMeta(tc);

  const r = await t.pedir("POST", t.A + "/whatsapp/registro", { codigo: "codigo", phoneNumberId: PHONE, wabaId: WABA, modo: "compartido" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.modo, "compartido");
  assert.equal(r.json.agenda, true);
  assert.ok(!llamadas.some((l) => l.ruta === `${PHONE}/register`), "el número ya está en la app del móvil: no se registra");
  const sync = llamadas.find((l) => l.ruta === `${PHONE}/smb_app_data`)!;
  assert.deepEqual(sync.cuerpo, { messaging_product: "whatsapp", sync_type: "smb_app_state_sync" });

  const conf = (await t.pedir("GET", t.A + "/config")).json.integraciones;
  assert.equal(conf.whatsappModo, "compartido");
  assert.equal((await t.pedir("GET", t.A + "/estado")).json.modo.whatsappCompartido, true);

  // Al desconectar vuelve a independiente
  await t.pedir("DELETE", t.A + "/whatsapp", {});
  assert.equal((await t.pedir("GET", t.A + "/config")).json.integraciones.whatsappModo, "independiente");
});

test("whatsapp compartido: si Meta no da la agenda, queda conectado y se abre una incidencia", async (tc) => {
  const t = await montar(tc);
  simularMeta(tc, { agendaFalla: true });
  const r = await t.pedir("POST", t.A + "/whatsapp/registro", { codigo: "codigo", phoneNumberId: PHONE, wabaId: WABA, modo: "compartido" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.agenda, false);
  const [inc] = await t.db.query("select titulo from incidencias where agencia_id = $1", [t.demo.id]);
  assert.match(inc.titulo, /agenda del WhatsApp compartido/);
});

test("whatsapp compartido: la agenda se clasifica y el asistente no contesta a los personales", async (tc) => {
  const t = await montar(tc, [[{ texto: "¡Hola! Sí, sigue disponible. ¿Quieres verlo?" }]]);
  const llamadas = simularMeta(tc);
  await t.pedir("POST", t.A + "/whatsapp/registro", { codigo: "codigo", phoneNumberId: PHONE, wabaId: WABA, modo: "compartido" });
  await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", telefono: CLIENTE, nombre: "Lola Cliente" });

  await webhook(t, agenda([
    { tel: MAMA, nombre: "Mamá" },
    { tel: CLIENTE, nombre: "Lola" },
    { tel: PROVEEDOR, nombre: "Fontanero" },
    { tel: "34600999999", nombre: "Borrado" },
  ]));
  await webhook(t, agenda([{ tel: "34600999999", nombre: "Borrado", accion: "remove" }]));

  let contactos = (await t.pedir("GET", t.A + "/whatsapp/contactos")).json.contactos;
  const estadoDe = (tel: string) => contactos.find((c: any) => c.telefono === tel)?.estado;
  assert.equal(estadoDe(MAMA), "pendiente");
  assert.equal(estadoDe(PROVEEDOR), "pendiente");
  assert.equal(estadoDe(CLIENTE), "cliente", "quien ya está en el CRM no hace falta clasificarlo");
  assert.equal(estadoDe("34600999999"), undefined, "borrado de la agenda antes de clasificarlo");
  assert.equal((await t.pedir("GET", t.A + "/config")).json.integraciones.whatsappContactosPendientes, 2);

  // Sin clasificar todavía: no se guarda ni se contesta
  await webhook(t, mensaje(MAMA, "¿Vienes a comer el domingo?", "wamid.1"));
  assert.equal((await t.repo.leads()).length, 1, "solo el cliente que ya estaba");

  const c = await t.pedir("POST", t.A + "/whatsapp/contactos/clasificar", { personales: [MAMA], clientes: [PROVEEDOR] });
  assert.equal(c.status, 200);
  assert.equal(c.json.pendientes, 0);
  contactos = (await t.pedir("GET", t.A + "/whatsapp/contactos")).json.contactos;
  assert.equal(estadoDe(MAMA), "personal");
  assert.equal(estadoDe(PROVEEDOR), "cliente");

  await webhook(t, mensaje(MAMA, "Te llamo luego", "wamid.2"));
  assert.equal((await t.repo.leads()).length, 1, "personal: no entra en el CRM");
  assert.equal((await t.db.query("select count(*)::int as n from mensajes where agencia_id = $1", [t.demo.id]))[0].n, 0, "ni se guarda su mensaje");

  // Un número que no está en la agenda se atiende como siempre
  await webhook(t, mensaje(DESCONOCIDO, "Hola, ¿sigue disponible el piso de la calle Mayor?", "wamid.3"));
  const nuevo = (await t.repo.buscarLead({ telefono: DESCONOCIDO }))!;
  assert.ok(nuevo);
  assert.ok(llamadas.some((l) => l.ruta === `${PHONE}/messages` && l.cuerpo.to === DESCONOCIDO), "el asistente le contesta");
  assert.ok(!llamadas.some((l) => l.ruta === `${PHONE}/messages` && l.cuerpo.to === MAMA));
});

test("whatsapp compartido: «Es personal» saca la conversación del CRM y deja de contestarle", async (tc) => {
  const t = await montar(tc);
  simularMeta(tc);
  await t.pedir("POST", t.A + "/whatsapp/registro", { codigo: "codigo", phoneNumberId: PHONE, wabaId: WABA, modo: "compartido" });
  const lead = await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", telefono: "600 777 888", nombre: "Primo Juan" });

  const r = await t.pedir("POST", t.A + `/leads/${lead.id}/personal`, {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(await t.repo.lead(lead.id), undefined, "la conversación sale del CRM");
  const [c] = (await t.pedir("GET", t.A + "/whatsapp/contactos")).json.contactos;
  assert.deepEqual([c.telefono, c.estado, c.origen, c.nombre], ["34600777888", "personal", "conversacion", "Primo Juan"]);

  await webhook(t, mensaje("34600777888", "¿Qué tal todo?", "wamid.10"));
  assert.equal((await t.repo.leads()).length, 0);

  // Alta y baja a mano
  assert.equal((await t.pedir("POST", t.A + "/whatsapp/contactos", { telefono: "abc" })).status, 400);
  assert.equal((await t.pedir("POST", t.A + "/whatsapp/contactos", { telefono: "611 222 333", nombre: "Gestor" })).status, 200);
  assert.equal((await t.pedir("GET", t.A + "/whatsapp/contactos")).json.contactos.length, 2);
  assert.equal((await t.pedir("DELETE", t.A + "/whatsapp/contactos/34600777888", {})).status, 200);
  assert.equal((await t.pedir("DELETE", t.A + "/whatsapp/contactos/34600777888", {})).status, 404);
  assert.deepEqual((await t.pedir("GET", t.A + "/whatsapp/contactos")).json.contactos.map((x: any) => x.telefono), ["34611222333"]);
});

test("whatsapp independiente: la agenda del móvil no se usa y se contesta a todos", async (tc) => {
  const t = await montar(tc, [[{ texto: "¡Hola! ¿En qué te ayudo?" }]]);
  const llamadas = simularMeta(tc);
  const r = await t.pedir("POST", t.A + "/whatsapp/registro", { codigo: "codigo", phoneNumberId: PHONE, wabaId: WABA });
  assert.equal(r.json.modo, "independiente");
  assert.ok(llamadas.some((l) => l.ruta === `${PHONE}/register`), "el alta de siempre registra el número");
  assert.ok(!llamadas.some((l) => l.ruta === `${PHONE}/smb_app_data`));

  await webhook(t, agenda([{ tel: MAMA, nombre: "Mamá" }]));
  assert.equal((await t.pedir("GET", t.A + "/whatsapp/contactos")).json.contactos.length, 0);
  await webhook(t, mensaje(MAMA, "Hola", "wamid.20"));
  assert.ok(await t.repo.buscarLead({ telefono: MAMA }));
  assert.equal((await t.pedir("GET", t.A + "/estado")).json.modo.whatsappCompartido, false);
});
