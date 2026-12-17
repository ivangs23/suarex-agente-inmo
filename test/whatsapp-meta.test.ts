import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { entorno } from "../src/config.js";
import { ejemplosPlantilla } from "../src/canales.js";

const TOKEN = "EAAG-token-de-prueba";
const PHONE = "1234567890123";
const WABA = "9876543210987";

/** Sustituye fetch para simular la Graph API de Meta sin salir a internet. */
function capturarMeta(tc: import("node:test").TestContext) {
  const original = globalThis.fetch;
  const llamadas: { metodo: string; ruta: string; cuerpo: any }[] = [];
  const plantillas: any[] = [
    { id: "1", name: "aviso_cita", language: "es", category: "UTILITY", status: "APPROVED", components: [{ type: "BODY", text: "Hola {{1}}, tu cita es mañana." }] },
  ];
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = new URL(String(url));
    if (u.hostname !== "graph.facebook.com") return original(url, init);
    const ruta = u.pathname.replace(/^\/v[\d.]+\//, "");
    const metodo = init?.method ?? "GET";
    const cuerpo = init?.body ? JSON.parse(init.body) : undefined;
    llamadas.push({ metodo, ruta: ruta + u.search, cuerpo });
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status });
    if (ruta === "oauth/access_token") {
      return u.searchParams.get("code") === "codigo-bueno" ? json({ access_token: TOKEN }) : json({ error: { message: "Invalid code" } }, 400);
    }
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${TOKEN}`) return json({ error: { message: "Invalid OAuth access token" } }, 401);
    if (ruta === PHONE && metodo === "GET") return json({ display_phone_number: "+34 600 000 000", verified_name: "Brisa Inmobiliaria" });
    if (ruta === `${WABA}/subscribed_apps`) return json({ success: true });
    if (ruta === `${PHONE}/register`) return json({ success: true });
    if (ruta === `${WABA}/message_templates` && metodo === "GET") return json({ data: plantillas });
    if (ruta === `${WABA}/message_templates` && metodo === "POST") {
      if (plantillas.some((p) => p.name === cuerpo.name)) return json({ error: { message: "duplicate", error_user_msg: "Ya existe una plantilla con ese nombre" } }, 400);
      plantillas.push({ id: String(plantillas.length + 1), name: cuerpo.name, language: cuerpo.language, category: cuerpo.category, status: "PENDING", components: cuerpo.components });
      return json({ id: String(plantillas.length), status: "PENDING", category: cuerpo.category });
    }
    if (ruta === `${WABA}/message_templates` && metodo === "DELETE") {
      const i = plantillas.findIndex((p) => p.name === u.searchParams.get("name"));
      if (i >= 0) plantillas.splice(i, 1);
      return json({ success: true });
    }
    return json({ error: { message: `ruta no simulada: ${metodo} ${ruta}` } }, 404);
  }) as typeof fetch;
  const antes = { ...entorno.whatsapp };
  Object.assign(entorno.whatsapp, { appId: "111", configId: "222", appSecret: "secreto" });
  tc.after(() => {
    globalThis.fetch = original;
    Object.assign(entorno.whatsapp, antes);
  });
  return { llamadas, plantillas };
}

test("whatsapp: el alta con Embedded Signup canjea el código, suscribe la app y registra el número", async (tc) => {
  const t = await montar(tc);
  const { llamadas } = capturarMeta(tc);

  const reg = await t.pedir("GET", t.A + "/whatsapp/registro");
  assert.deepEqual({ disponible: reg.json.disponible, appId: reg.json.appId, configId: reg.json.configId }, { disponible: true, appId: "111", configId: "222" });
  assert.equal(reg.json.appSecret, undefined, "el secreto no sale al navegador");

  const sinDatos = await t.pedir("POST", t.A + "/whatsapp/registro", { codigo: "codigo-bueno" });
  assert.equal(sinDatos.status, 400);
  const malo = await t.pedir("POST", t.A + "/whatsapp/registro", { codigo: "otro", phoneNumberId: PHONE, wabaId: WABA });
  assert.equal(malo.status, 400);
  assert.match(malo.json.error, /no aceptó el código/);

  const r = await t.pedir("POST", t.A + "/whatsapp/registro", { codigo: "codigo-bueno", phoneNumberId: PHONE, wabaId: WABA });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.numero, "+34 600 000 000");
  assert.ok(llamadas.some((l) => l.ruta === `${WABA}/subscribed_apps` && l.metodo === "POST"));
  const register = llamadas.find((l) => l.ruta === `${PHONE}/register`)!;
  assert.match(register.cuerpo.pin, /^\d{6}$/);

  const conf = await t.pedir("GET", t.A + "/config");
  assert.equal(conf.json.integraciones.whatsappConectado, true);
  assert.equal(conf.json.integraciones.whatsappGestionPlantillas, true);
  assert.doesNotMatch(JSON.stringify(conf.json), /EAAG-token/, "el token no vuelve a salir");
});

test("whatsapp: plantillas se listan, se crean con ejemplos y se borran en Meta", async (tc) => {
  const t = await montar(tc);
  const { llamadas, plantillas } = capturarMeta(tc);

  // Sin número conectado no hay plantillas; conectado a mano sin WABA, tampoco
  assert.equal((await t.pedir("GET", t.A + "/whatsapp/plantillas")).status, 409);
  assert.equal((await t.pedir("PUT", t.A + "/whatsapp", { phoneNumberId: PHONE, token: TOKEN })).status, 200);
  const sinWaba = await t.pedir("GET", t.A + "/whatsapp/plantillas");
  assert.equal(sinWaba.status, 409);
  assert.match(sinWaba.json.error, /cuenta de WhatsApp Business/);
  assert.equal((await t.pedir("PUT", t.A + "/whatsapp", { phoneNumberId: PHONE, token: TOKEN, wabaId: WABA })).status, 200);

  const lista = await t.pedir("GET", t.A + "/whatsapp/plantillas");
  assert.equal(lista.status, 200, JSON.stringify(lista.json));
  assert.equal(lista.json.meta[0].nombre, "aviso_cita");
  assert.equal(lista.json.meta[0].estado, "APPROVED");
  assert.deepEqual(lista.json.importadas, ["aviso_cita"], "la aprobada en Meta pasa a la app");
  const enApp = lista.json.app.find((p: any) => p.nombre === "novedad_inmueble");
  assert.equal(enApp.estado, null);
  assert.equal(enApp.categoria, "MARKETING");
  const conf = await t.pedir("GET", t.A + "/config");
  assert.equal(conf.json.config.whatsapp.plantillas.aviso_cita, "Hola {{1}}, tu cita es mañana.");

  assert.equal((await t.pedir("POST", t.A + "/whatsapp/plantillas", { nombre: "Con Mayúsculas", texto: "Hola" })).status, 400);
  assert.equal((await t.pedir("POST", t.A + "/whatsapp/plantillas", { nombre: "acaba_en_variable", texto: "Hola {{1}}" })).status, 400);

  const texto = "Hola {{1}}, ¿sigues buscando {{2}}? Te llamamos cuando quieras.";
  const creada = await t.pedir("POST", t.A + "/whatsapp/plantillas", { nombre: "seguimiento_busqueda", texto, categoria: "MARKETING" });
  assert.equal(creada.status, 200, JSON.stringify(creada.json));
  assert.equal(creada.json.estado, "PENDING");
  const post = llamadas.find((l) => l.metodo === "POST" && l.ruta === `${WABA}/message_templates`)!;
  assert.equal(post.cuerpo.category, "MARKETING");
  assert.equal(post.cuerpo.language, "es");
  assert.deepEqual(post.cuerpo.components[0].example.body_text[0].length, 2);
  assert.equal((await t.pedir("GET", t.A + "/config")).json.config.whatsapp.plantillas.seguimiento_busqueda, texto);

  const repetida = await t.pedir("POST", t.A + "/whatsapp/plantillas", { nombre: "seguimiento_busqueda", texto });
  assert.equal(repetida.status, 400);
  assert.match(repetida.json.error, /Ya existe/);

  assert.equal((await t.pedir("DELETE", t.A + "/whatsapp/plantillas/seguimiento_busqueda", {})).status, 200);
  assert.ok(!plantillas.some((p) => p.name === "seguimiento_busqueda"));
  const tras = (await t.pedir("GET", t.A + "/config")).json.config.whatsapp.plantillas;
  assert.equal(tras.seguimiento_busqueda, undefined, "borrada en Meta, desaparece también de la app");

  // Las que solo están en la app se pueden borrar sin tocar Meta, salvo las que usa el asistente
  const antes = llamadas.length;
  assert.equal((await t.pedir("DELETE", t.A + "/whatsapp/plantillas/novedad_inmueble?soloApp=1", {})).status, 200);
  assert.equal(llamadas.length, antes, "no llama a Meta");
  assert.equal((await t.pedir("GET", t.A + "/config")).json.config.whatsapp.plantillas.novedad_inmueble, undefined);
  const enUso = await t.pedir("DELETE", t.A + "/whatsapp/plantillas/primer_contacto_lead?soloApp=1", {});
  assert.equal(enUso.status, 409);
  assert.ok((await t.pedir("GET", t.A + "/config")).json.config.whatsapp.plantillas.primer_contacto_lead);
});

test("whatsapp: ejemplos de plantilla según las variables", () => {
  assert.deepEqual(ejemplosPlantilla("Sin variables"), []);
  assert.equal(ejemplosPlantilla("Hola {{1}}, {{3}} y {{2}}.").length, 3);
});
