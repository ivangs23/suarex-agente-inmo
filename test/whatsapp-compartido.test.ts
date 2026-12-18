import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { montar } from "./montaje.js";
import { entorno } from "../src/config.js";
import { finDelDia } from "../src/tiempo.js";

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
  const t = await montar(tc, [[{ texto: "inmobiliario" }], [{ texto: "¡Hola! Sí, sigue disponible. ¿Quieres verlo?" }]]);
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

  // Un número que no está en la agenda y escribe de inmuebles se atiende como siempre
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

const eco = (a: string, texto: string, id: string) => ({
  object: "whatsapp_business_account",
  entry: [{ id: WABA, changes: [{ field: "smb_message_echoes", value: { messaging_product: "whatsapp", metadata: { phone_number_id: PHONE }, message_echoes: [{ from: "34600000000", to: a, id, timestamp: "1734530000", type: "text", text: { body: texto } }] } }] }],
});

const enviadosA = (llamadas: { ruta: string; cuerpo: any }[], tel: string) => llamadas.filter((l) => l.ruta === `${PHONE}/messages` && l.cuerpo.to === tel);

async function compartido(t: Awaited<ReturnType<typeof montar>>) {
  const r = await t.pedir("POST", t.A + "/whatsapp/registro", { codigo: "codigo", phoneNumberId: PHONE, wabaId: WABA, modo: "compartido" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}

test("tiempo: fin del día en la hora de la agencia, con horario de invierno y de verano", () => {
  assert.equal(finDelDia(new Date("2026-12-18T14:00:00Z"), "Europe/Madrid").toISOString(), "2026-12-18T23:00:00.000Z");
  assert.equal(finDelDia(new Date("2026-07-01T10:00:00Z"), "Europe/Madrid").toISOString(), "2026-07-01T22:00:00.000Z");
  assert.equal(finDelDia(new Date("2026-12-18T23:30:00Z"), "Europe/Madrid").toISOString(), "2026-12-19T23:00:00.000Z", "pasada la medianoche ya es el día siguiente");
});

test("whatsapp compartido: si el dueño contesta desde el móvil, el asistente calla con ese cliente el resto del día", async (tc) => {
  const t = await montar(tc, [[{ texto: "¡Buenos días, Lola! Te cuento." }]]);
  const llamadas = simularMeta(tc);
  await compartido(t);
  const lola = await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", telefono: CLIENTE, nombre: "Lola" });

  // Escribe la clienta y, antes de que conteste el asistente, contesta el dueño desde el móvil
  await t.motor.recibirWhatsApp(t.demo.id, { telefono: CLIENTE, texto: "¿Puedo ir a verlo esta tarde?" });
  await webhook(t, eco(CLIENTE, "Claro Lola, te espero a las 18:00", "wamid.eco1"));
  await webhook(t, eco(CLIENTE, "Claro Lola, te espero a las 18:00", "wamid.eco1")); // Meta lo reenvía
  assert.equal(enviadosA(llamadas, CLIENTE).length, 0, "la respuesta que iba a salir se cancela");
  let l = (await t.repo.lead(lola.id))!;
  assert.deepEqual(l.mensajes.map((m) => [m.de, m.texto]), [["lead", "¿Puedo ir a verlo esta tarde?"], ["comercial", "Claro Lola, te espero a las 18:00"]]);
  assert.equal(l.pausaHasta, "2026-12-14T23:00:00.000Z", "hasta la medianoche de Madrid");

  // Durante el día, lo que escriba se guarda y avisa, pero el asistente no contesta
  await webhook(t, mensaje(CLIENTE, "Perfecto, allí estaré", "wamid.c2"));
  assert.equal(enviadosA(llamadas, CLIENTE).length, 0);
  assert.equal(t.modelo.consumidos(), 0);
  const avisos = (await t.pedir("GET", t.A + "/estado")).json.avisos;
  assert.ok(avisos.some((a: any) => /hoy lo llevas tú desde el móvil/.test(a.texto)));
  assert.equal(await t.motor.seguimientos(t.demo.id, true).then((x) => x.length), 0, "tampoco salen seguimientos");

  // Al día siguiente vuelve a contestar el asistente
  t.mover(15 * 3_600_000);
  await webhook(t, mensaje(CLIENTE, "Buenos días, ¿me mandas la dirección?", "wamid.c3"));
  assert.equal(enviadosA(llamadas, CLIENTE).length, 1);
  const peticion = JSON.stringify(t.modelo.peticiones.at(-1));
  assert.match(peticion, /desde el WhatsApp del móvil/, "el asistente sabe lo que escribió el dueño");

  // Los mensajes del dueño a personales o a quien no es cliente no tocan el CRM
  await webhook(t, eco(MAMA, "Ahora te llamo", "wamid.eco2"));
  assert.equal((await t.repo.leads()).length, 1);
});

test("whatsapp compartido: «Devolver al asistente» quita la pausa", async (tc) => {
  const t = await montar(tc, [[{ texto: "Te paso la dirección ahora mismo." }]]);
  const llamadas = simularMeta(tc);
  await compartido(t);
  const lola = await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", telefono: CLIENTE, nombre: "Lola" });
  await webhook(t, eco(CLIENTE, "Hola Lola", "wamid.eco3"));
  await webhook(t, mensaje(CLIENTE, "¿Me pasas la dirección?", "wamid.c4"));
  assert.equal(enviadosA(llamadas, CLIENTE).length, 0);
  assert.equal((await t.pedir("POST", t.A + `/leads/${lola.id}/devolver`, {})).status, 200);
  await t.motor.esperar();
  assert.equal((await t.repo.lead(lola.id))!.pausaHasta, undefined);
  assert.equal(enviadosA(llamadas, CLIENTE).length, 1, "contesta lo que quedó sin respuesta");
});

test("whatsapp compartido: la IA aparta a «Por revisar» lo que no va de inmuebles", async (tc) => {
  const t = await montar(tc, [[{ texto: "personal" }], [{ texto: "inmobiliario" }], [{ texto: "Hola Pepe, ¿qué piso te interesa?" }]]);
  const llamadas = simularMeta(tc);
  await compartido(t);

  await webhook(t, mensaje(DESCONOCIDO, "Papá, ¿vienes a comer?", "wamid.p1"));
  assert.equal(t.modelo.peticiones[0].model, entorno.modeloRapido, "la clasificación usa el modelo rápido");
  await webhook(t, mensaje(DESCONOCIDO, "Que hay paella", "wamid.p2"));
  assert.equal(t.modelo.consumidos(), 1, "solo se clasifica el primer mensaje");
  assert.equal((await t.repo.leads()).length, 0, "no entra en el CRM");
  assert.equal(enviadosA(llamadas, DESCONOCIDO).length, 0);
  let lista = (await t.pedir("GET", t.A + "/whatsapp/contactos")).json.porRevisar;
  assert.equal(lista.length, 1);
  assert.deepEqual([lista[0].motivo, lista[0].mensajes.map((m: any) => m.texto)], ["personal", ["Papá, ¿vienes a comer?", "Que hay paella"]]);
  assert.equal((await t.pedir("GET", t.A + "/config")).json.integraciones.whatsappPorRevisar, 1);

  // «Es personal»: pasa a la lista de personales
  assert.equal((await t.pedir("POST", t.A + `/whatsapp/por-revisar/${DESCONOCIDO}/personal`, {})).status, 200);
  const c = (await t.pedir("GET", t.A + "/whatsapp/contactos")).json;
  assert.equal(c.porRevisar.length, 0);
  assert.equal(c.contactos.find((x: any) => x.telefono === DESCONOCIDO).estado, "personal");

  // Si la IA dice que va de inmuebles, entra en el CRM y contesta el asistente
  const PEPE = "34677000111";
  await webhook(t, mensaje(PEPE, "Buenas, ¿el piso de la calle Mayor sigue libre?", "wamid.p3"));
  assert.equal(t.modelo.peticiones[1].model, entorno.modeloRapido);
  assert.equal(t.modelo.peticiones[2].model, entorno.modelo, "la respuesta la escribe el asistente de siempre");
  const pepe = await t.repo.buscarLead({ telefono: PEPE });
  assert.ok(pepe, "la IA dijo inmobiliario");
  assert.equal(enviadosA(llamadas, PEPE).length, 1);
  assert.equal((await t.pedir("POST", t.A + `/whatsapp/por-revisar/${PEPE}/cliente`, {})).status, 404);
});

test("whatsapp compartido: «Es cliente» pasa al CRM lo que estaba por revisar", async (tc) => {
  const t = await montar(tc, [[{ texto: "personal" }], [{ texto: "¡Hola! Te cuento lo del piso." }]]);
  const llamadas = simularMeta(tc);
  await compartido(t);
  await webhook(t, mensaje(DESCONOCIDO, "Te paso la factura del mes", "wamid.r1"));
  const r = await t.pedir("POST", t.A + `/whatsapp/por-revisar/${DESCONOCIDO}/cliente`, {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const lead = (await t.repo.lead(r.json.leadId))!;
  assert.deepEqual(lead.mensajes.map((m) => m.texto), ["Te paso la factura del mes"]);
  assert.equal(enviadosA(llamadas, DESCONOCIDO).length, 0, "a los mensajes viejos contesta el equipo");
  assert.equal((await t.pedir("GET", t.A + "/whatsapp/contactos")).json.contactos.find((x: any) => x.telefono === DESCONOCIDO).estado, "cliente");

  await webhook(t, mensaje(DESCONOCIDO, "¿Y lo del piso de la playa?", "wamid.r2"));
  assert.equal(t.modelo.consumidos(), 2, "ya es cliente: no se vuelve a clasificar");
  assert.equal(enviadosA(llamadas, DESCONOCIDO).length, 1);
});

test("whatsapp compartido: un «hola» a secas espera; si contesta el dueño es suyo, si no, contesta el asistente", async (tc) => {
  const t = await montar(tc, [[{ texto: "dudoso" }], [{ texto: "dudoso" }], [{ texto: "¡Hola! ¿En qué te puedo ayudar?" }]]);
  const llamadas = simularMeta(tc);
  await compartido(t);
  t.motor.esperaDudosoMs = 300;

  // Contesta el dueño antes de que pase la espera: la conversación es suya
  await webhook(t, mensaje(DESCONOCIDO, "Hola", "wamid.d1"));
  await webhook(t, eco(DESCONOCIDO, "¡Hombre! ¿Qué tal?", "wamid.eco4"));
  await new Promise((r) => setTimeout(r, 400));
  await t.motor.esperar();
  assert.equal((await t.repo.leads()).length, 0);
  const [p] = (await t.pedir("GET", t.A + "/whatsapp/contactos")).json.porRevisar;
  assert.deepEqual([p.telefono, p.motivo, p.mensajes[0].texto], [DESCONOCIDO, "contestado", "Hola"]);

  // Nadie contesta: pasada la espera, el asistente saluda
  const OTRO = "34688000222";
  await webhook(t, mensaje(OTRO, "Hola", "wamid.d2"));
  await webhook(t, mensaje(OTRO, "¿Estás?", "wamid.d3"));
  assert.equal((await t.repo.leads()).length, 0, "durante la espera no entra en el CRM");
  assert.equal(t.modelo.consumidos(), 2, "el segundo mensaje no se clasifica");
  await new Promise((r) => setTimeout(r, 400));
  await new Promise((r) => setTimeout(r, 100));
  await t.motor.esperar();
  const lead = (await t.repo.buscarLead({ telefono: OTRO }))!;
  assert.deepEqual(lead.mensajes.filter((m) => m.de === "lead").map((m) => m.texto), ["Hola", "¿Estás?"]);
  assert.equal(enviadosA(llamadas, OTRO).length, 1);
});
