import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { montar, CLAVE } from "./montaje.js";
import { emailDePortalDeEjemplo } from "../src/portal.js";

/** Crea una segunda agencia (no demo) con su administrador, como lo haría SuarEx desde el panel. */
async function segundaAgencia(t: Awaited<ReturnType<typeof montar>>) {
  const yo = (await t.entrar("yo@suarex.es"))!;
  const b = await t.post("/api/admin/agencias", { nombre: "Fincas Norte", admin: { email: "admin@norte.es", nombre: "Ana", contrasena: CLAVE } }, yo);
  const cookieB = (await t.entrar("admin@norte.es"))!;
  return { b, cookieB, yo, B: `/api/agencias/${b.id}` };
}

/** Sustituye fetch para capturar las llamadas a la API de WhatsApp sin salir a internet. */
function capturarGraph(tc: import("node:test").TestContext) {
  const original = globalThis.fetch;
  const llamadas: { url: string; auth: string; cuerpo: any }[] = [];
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).startsWith("https://graph.facebook.com/") && !init?.method) {
      // Comprobación del número al conectarlo
      if (String(init?.headers?.Authorization).includes("malo")) return new Response(JSON.stringify({ error: { message: "Invalid OAuth access token" } }), { status: 401 });
      return new Response(JSON.stringify({ display_phone_number: "+34 600 000 222", verified_name: "Fincas Norte" }), { status: 200 });
    }
    if (String(url).startsWith("https://graph.facebook.com/")) {
      llamadas.push({ url: String(url), auth: init.headers.Authorization, cuerpo: JSON.parse(init.body) });
      return new Response(JSON.stringify({ messages: [{ id: "wamid.x" }] }), { status: 200 });
    }
    return original(url, init);
  }) as typeof fetch;
  tc.after(() => {
    globalThis.fetch = original;
  });
  return llamadas;
}

test("cada agencia solo ve lo suyo", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola, soy Lucía" }]]);
  const { b, cookieB, B } = await segundaAgencia(t);
  await t.post(t.A + "/sim/whatsapp", { telefono: "600000001", texto: "Hola" });
  await t.motor.esperar();

  assert.equal((await t.pedir("GET", t.A + "/estado", undefined, cookieB)).status, 403, "B no entra en A");
  assert.equal((await t.pedir("GET", B + "/estado")).status, 403, "A no entra en B");
  assert.equal((await t.pedir("GET", B + "/estado", undefined, cookieB)).json.leads.length, 0);
  assert.equal((await t.pedir("GET", t.A + "/estado")).json.leads.length, 1);

  // Ni con el id de un contacto de A se puede tocar desde B
  const [leadA] = await t.repo.leads();
  assert.equal((await t.pedir("POST", `${B}/leads/${leadA.id}/pasar-a-persona`, {}, cookieB)).status, 200);
  assert.notEqual((await t.repo.lead(leadA.id))!.estado, "humano", "la consulta de B no afecta a A");

  // B no es demo: no tiene simulador
  assert.equal((await t.pedir("POST", B + "/sim/whatsapp", { telefono: "1", texto: "x" }, cookieB)).status, 403);
  assert.equal(b.modoDemo, false);
});

test("sesión: credenciales, cookie, JSON obligatorio y cierre", async (tc) => {
  const t = await montar(tc);
  assert.equal(await t.entrar("admin@brisa.es", "mala-contrasena"), null);
  assert.equal((await t.pedir("GET", t.A + "/estado", undefined, "")).status, 401);
  const r = await fetch(t.base + t.A + "/leads/x/devolver", { method: "POST", headers: { Cookie: (await t.entrar("admin@brisa.es"))!, "Content-Type": "application/x-www-form-urlencoded" }, body: "a=1" });
  assert.equal(r.status, 415, "un formulario de otra web no puede cambiar datos");
  const c = (await t.entrar("admin@brisa.es"))!;
  await t.post("/api/auth/salir", {}, c);
  assert.equal((await t.pedir("GET", t.A + "/estado", undefined, c)).status, 401);
  // La contraseña se guarda con hash
  const [u] = await t.db.query("select hash from usuarios where email = 'admin@brisa.es'");
  assert.match(u.hash, /^scrypt\$/);
});

test("roles: un comercial atiende pero no configura; solo SuarEx crea agencias", async (tc) => {
  const t = await montar(tc);
  await t.post(t.A + "/usuarios", { email: "marta@brisa.es", nombre: "Marta", contrasena: CLAVE, rol: "comercial" });
  const marta = (await t.entrar("marta@brisa.es"))!;
  assert.equal((await t.pedir("GET", t.A + "/estado", undefined, marta)).status, 200);
  assert.equal((await t.pedir("GET", t.A + "/config", undefined, marta)).status, 403);
  assert.equal((await t.pedir("PUT", t.A + "/inmuebles/X-1", {}, marta)).status, 403);
  assert.equal((await t.pedir("POST", "/api/admin/agencias", { nombre: "X" })).status, 403, "un admin de agencia no crea agencias");
  assert.equal((await t.pedir("POST", t.A + "/usuarios", { email: "x@x.es", nombre: "X", contrasena: CLAVE, rol: "superadmin" })).status, 400);
});

test("WhatsApp: un único webhook reparte cada mensaje a su agencia y responde con su número", async (tc) => {
  const llamadas = capturarGraph(tc);
  const t = await montar(tc, [[{ texto: "Hola, soy el asistente de Fincas Norte" }]]);
  const { b, cookieB, B } = await segundaAgencia(t);
  const malo = await t.pedir("PUT", B + "/whatsapp", { phoneNumberId: "222", token: "token-malo" }, cookieB);
  assert.equal(malo.status, 400);
  assert.match(malo.json.error, /Meta rechaza el token/);
  const bueno = await t.pedir("PUT", B + "/whatsapp", { phoneNumberId: "222", token: "token-de-norte" }, cookieB);
  assert.equal(bueno.status, 200);
  assert.equal(bueno.json.nombre, "Fincas Norte");
  assert.equal((await t.pedir("PUT", t.A + "/whatsapp", { phoneNumberId: "222", token: "otro" })).status, 409, "un número no puede estar en dos agencias");

  const [fila] = await t.db.query("select whatsapp_credenciales from agencias where id = $1", [b.id]);
  assert.doesNotMatch(fila.whatsapp_credenciales, /token-de-norte/, "el token se guarda cifrado");

  const payload = { entry: [{ changes: [{ value: { metadata: { phone_number_id: "222" }, contacts: [{ wa_id: "34655000111", profile: { name: "Rafa" } }], messages: [{ from: "34655000111", id: "wamid.1", type: "text", text: { body: "Hola, ¿tenéis pisos en alquiler?" } }] } }] }] };
  const r = await fetch(t.base + "/webhooks/whatsapp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 100));
  await t.motor.esperar();

  const leadsB = (await t.pedir("GET", B + "/estado", undefined, cookieB)).json.leads;
  assert.equal(leadsB.length, 1);
  assert.equal(leadsB[0].nombre, "Rafa");
  assert.equal((await t.repo.leads()).length, 0, "no entra en la agencia demo");
  assert.equal(llamadas.length, 1);
  assert.match(llamadas[0].url, /\/222\/messages$/);
  assert.equal(llamadas[0].auth, "Bearer token-de-norte");
  assert.equal(llamadas[0].cuerpo.text.body, "Hola, soy el asistente de Fincas Norte");
  assert.match(JSON.stringify(t.modelo.peticiones[0].system), /Fincas Norte/);
});

test("WhatsApp: rechaza webhooks sin firma válida cuando hay secreto", async (tc) => {
  const t = await montar(tc);
  const { firmaWhatsAppValida } = await import("../src/canales.js");
  const cuerpo = Buffer.from("{}");
  const firma = "sha256=" + crypto.createHmac("sha256", "s").update(cuerpo).digest("hex");
  assert.equal(firmaWhatsAppValida(cuerpo, firma, "s"), true);
  assert.equal(firmaWhatsAppValida(cuerpo, "sha256=00", "s"), false);
  assert.ok(t);
});

test("email: cada agencia tiene su URL secreta de entrada", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Carmen, gracias por escribirnos." }]]);
  const { cookieB, B } = await segundaAgencia(t);
  const cfg = (await t.pedir("GET", B + "/config", undefined, cookieB)).json;
  const url = new URL(cfg.integraciones.emailWebhook);
  const correo = emailDePortalDeEjemplo({ portal: "fotocasa", ref: "N-1", nombre: "Carmen", email: "carmen@example.com", telefono: "", mensaje: "Info, por favor" });

  assert.equal((await fetch(t.base + "/webhooks/email/token-falso", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: "x@x.es", subject: "a", text: "b" }) })).status, 404);
  const r = await fetch(t.base + url.pathname, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: "avisos@fotocasa.es", subject: correo.asunto, text: correo.texto }) });
  assert.equal(r.status, 202);
  await new Promise((res) => setTimeout(res, 100));
  await t.motor.esperar();
  const leads = (await t.pedir("GET", B + "/estado", undefined, cookieB)).json.leads;
  assert.equal(leads[0].origen, "fotocasa");
  assert.equal(leads[0].mensajes.at(-1).texto, "Hola Carmen, gracias por escribirnos.");
});

test("configuración e inmuebles desde el panel cambian lo que sabe el agente", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola" }]]);
  const { json: actual } = await t.pedir("GET", t.A + "/config");
  const mal = await t.pedir("PUT", t.A + "/config", { config: { ...actual.config, horarioVisitas: { ...actual.config.horarioVisitas, duracionMinutos: 1 } } });
  assert.equal(mal.status, 400);
  const ok = await t.pedir("PUT", t.A + "/config", { nombre: "Brisa Inmobiliaria", config: { ...actual.config, asistente: { ...actual.config.asistente, nombre: "Sofía" } } });
  assert.equal(ok.status, 200);

  // Un comercial de otra agencia no vale para un inmueble de esta
  const { cookieB, B } = await segundaAgencia(t);
  const { id: ajeno } = await t.post(B + "/comerciales", { nombre: "Pepe", email: "", telefono: "", zonas: [], activo: true }, cookieB);
  const [marta] = (await t.repo.comerciales()).filter((c) => c.nombre === "Marta Ruiz");
  const inmueble = { titulo: "Dúplex en Benimaclet", operacion: "venta", precio: 310000, barrio: "Benimaclet", direccion: "Calle X", m2: 120, habitaciones: 4, banos: 2, planta: "4ª", extras: [], estado: "disponible", comercial: marta.id };
  assert.equal((await t.pedir("PUT", t.A + "/inmuebles/BM-999", { ...inmueble, comercial: ajeno })).status, 400);
  assert.equal((await t.pedir("PUT", t.A + "/inmuebles/BM-999", inmueble)).status, 200);

  await t.post(t.A + "/sim/whatsapp", { telefono: "600000009", texto: "Hola" });
  await t.motor.esperar();
  const sistema = JSON.stringify(t.modelo.peticiones[0].system);
  assert.match(sistema, /Eres Sofía, el asistente automático de Brisa Inmobiliaria/);
  assert.match(sistema, /BM-999 · Dúplex en Benimaclet/);
});
