import { test } from "node:test";
import assert from "node:assert/strict";
import { montar, CLAVE } from "./montaje.js";
import { definicionesPara } from "../src/herramientas.js";
import { promptSistema } from "../src/prompt.js";
import { dnsSeguro } from "../src/redSegura.js";

/** Cambia el plan de la agencia demo como lo haría SuarEx desde /admin. */
async function ponerPlan(t: Awaited<ReturnType<typeof montar>>, plan: "esencial" | "asistente" | "agencia") {
  await t.agencias.cambiarPlan(t.demo.id, { plan });
}

/** Captura las llamadas al webhook de eventos sin salir a internet. */
function capturarWebhook(tc: import("node:test").TestContext) {
  const original = globalThis.fetch;
  const resolverOriginal = dnsSeguro.resolver;
  // crm.example no existe: se hace pasar por una dirección pública
  dnsSeguro.resolver = async (h) => (h === "crm.example" ? [{ address: "93.184.216.34" }] : resolverOriginal(h));
  const llamadas = [] as string[];
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).startsWith("https://crm.example/")) {
      llamadas.push(JSON.parse(init.body).evento);
      return new Response("{}", { status: 200 });
    }
    return original(url, init);
  }) as typeof fetch;
  tc.after(() => {
    globalThis.fetch = original;
    dnsSeguro.resolver = resolverOriginal;
  });
  return llamadas;
}

test("Esencial: un lead de portal deja una respuesta sugerida y no se envía nada hasta pulsar Enviar", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Laura, gracias por escribir. El piso sigue disponible." }], [{ texto: "Claro, ¿te viene bien el jueves?" }]]);
  await ponerPlan(t, "esencial");
  const { leadId } = await t.post(t.A + "/sim/portal", { ref: "BM-101", nombre: "Laura", email: "laura@example.com", telefono: "612000111", mensaje: "¿Sigue disponible?" });
  await t.motor.esperar();

  let lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.borrador, "Hola Laura, gracias por escribir. El piso sigue disponible.");
  assert.ok(lead.borradorEn);
  assert.ok(!lead.mensajes.some((m) => m.de === "agente" || m.de === "comercial"), "ni email ni WhatsApp de primer contacto");
  assert.equal(t.correos.filter((c) => c.para === "laura@example.com").length, 0);
  const peticion = JSON.stringify(t.modelo.peticiones[0].messages);
  assert.match(peticion, /Petición interna del equipo/, "es un borrador, no un turno del asistente");
  assert.match(peticion, /línea breve de privacidad/, "la primera respuesta lleva la línea de privacidad");
  assert.equal(t.modelo.peticiones[0].tools, undefined, "el borrador no usa herramientas");
  const aviso = (await t.repo.avisos()).find((a) => a.leadId === leadId)!;
  assert.match(aviso.texto, /respuesta sugerida para revisar/);

  // El panel recibe el borrador y el plan
  const estado = (await t.pedir("GET", `${t.A}/estado`)).json;
  assert.equal(estado.agencia.plan.id, "esencial");
  assert.equal(estado.leads.find((l: any) => l.id === leadId).borrador, lead.borrador);

  // Al pulsar Enviar sale el mensaje y el borrador desaparece
  await t.post(`${t.A}/leads/${leadId}/responder`, { texto: lead.borrador });
  lead = (await t.repo.lead(leadId))!;
  assert.equal(t.correos.filter((c) => c.para === "laura@example.com").length, 1);
  assert.equal(lead.mensajes.at(-1)!.de, "comercial");
  assert.equal(lead.borrador, undefined);

  // Si vuelve a escribir, nueva respuesta sugerida (sin línea de privacidad) y sin envío automático
  await t.post(t.A + "/sim/email", { de: "laura@example.com", nombre: "Laura", asunto: "Re: Tu consulta", texto: "¿Puedo verlo esta semana?" });
  await t.motor.esperar();
  lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.borrador, "Claro, ¿te viene bien el jueves?");
  assert.doesNotMatch(JSON.stringify(t.modelo.peticiones[1].messages), /línea breve de privacidad/);
  assert.equal(lead.mensajes.at(-1)!.de, "lead");

  // Sin seguimientos automáticos
  t.mover(5 * 86_400_000);
  assert.deepEqual(await t.motor.seguimientos(t.demo.id, true), []);
  assert.equal(t.modelo.consumidos(), 2);
});

test("Esencial: por WhatsApp tampoco contesta solo", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola, soy del equipo. ¿En qué te ayudo?" }]]);
  await ponerPlan(t, "esencial");
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "600111222", nombre: "Pablo", texto: "Hola, info del ático" });
  await t.motor.esperar();
  const lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.borrador, "Hola, soy del equipo. ¿En qué te ayudo?");
  assert.deepEqual(lead.mensajes.map((m) => m.de), ["lead"]);
});

test("Asistente: el propietario pasa a una persona con aviso normal y no hay oportunidades ni webhook", async (tc) => {
  const llamadas = capturarWebhook(tc);
  const t = await montar(tc, [
    [{ herramienta: { nombre: "pasar_a_humano", entrada: { motivo: "Propietario que quiere vender", resumen: "Piso en Ruzafa", es_propietario: true } } }],
    [{ texto: "Un compañero te escribe en breve." }],
  ]);
  // Con el plan Agencia guarda la URL del webhook; luego baja a Asistente
  const cfg = (await t.pedir("GET", `${t.A}/config`)).json;
  await t.pedir("PUT", `${t.A}/config`, { nombre: cfg.nombre, config: { ...cfg.config, crmWebhookUrl: "https://crm.example/hook" } });
  await ponerPlan(t, "asistente");

  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "633000111", nombre: "Carmen", texto: "Quiero vender mi piso" });
  await t.motor.esperar();
  const lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.estado, "humano", "nunca se pierde el lead");
  assert.equal(lead.mensajes.at(-1)!.de, "agente", "el asistente sí contesta solo en Asistente");
  const avisos = (await t.repo.avisos()).filter((a) => a.leadId === leadId);
  assert.ok(avisos.some((a) => a.tipo === "humano"));
  assert.ok(!avisos.some((a) => a.tipo === "captacion"));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(llamadas.length, 0, "sin webhook en el plan no se llama a la URL");

  // La URL guardada no se puede cambiar sin el plan, pero tampoco se pierde
  await t.pedir("PUT", `${t.A}/config`, { nombre: cfg.nombre, config: { ...cfg.config, crmWebhookUrl: "https://otro.example/x" } });
  assert.equal((await t.agencias.porId(t.demo.id))!.config.crmWebhookUrl, "https://crm.example/hook");

  // Oportunidades: el cruce no se ejecuta al crear un piso y los endpoints responden 403
  const [c1] = await t.repo.comerciales();
  const nuevo = { titulo: "Piso nuevo en Ruzafa", operacion: "venta", precio: 200000, barrio: "Ruzafa", direccion: "", m2: 80, habitaciones: 3, banos: 1, planta: "1ª", extras: [], estado: "disponible", comercial: c1.id };
  const r = await t.pedir("PUT", `${t.A}/inmuebles/BM-900`, nuevo);
  assert.ok(r.status < 300, r.texto);
  assert.equal(r.json.propuestas, 0);
  const cruzar = await t.pedir("POST", `${t.A}/inmuebles/BM-101/cruzar`, {});
  assert.equal(cruzar.status, 403);
  assert.equal(cruzar.json.planNecesario, "agencia");
  assert.equal((await t.pedir("GET", `${t.A}/leads/${leadId}/encajan`)).json.planNecesario, "agencia");
  assert.equal((await t.pedir("POST", `${t.A}/propuestas`, { leadId, ref: "BM-101" })).status, 403);

  // De vuelta en Agencia, el webhook vuelve a funcionar
  await ponerPlan(t, "agencia");
  await t.post(`${t.A}/leads/${leadId}/responder`, { texto: "Hola Carmen, te llamo ahora." });
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(llamadas.includes("mensaje_enviado"));
});

test("límite de usuarios: el cuarto usuario en Esencial devuelve 409 y bajar de plan no quita a nadie", async (tc) => {
  const t = await montar(tc);
  await t.post(`${t.A}/usuarios`, { email: "c1@brisa.es", nombre: "Uno", contrasena: CLAVE, rol: "comercial" });
  await t.post(`${t.A}/usuarios`, { email: "c2@brisa.es", nombre: "Dos", contrasena: CLAVE, rol: "comercial" });
  await t.post(`${t.A}/usuarios`, { email: "c3@brisa.es", nombre: "Tres", contrasena: CLAVE, rol: "comercial" });
  await ponerPlan(t, "esencial");
  assert.equal((await t.pedir("GET", `${t.A}/usuarios`)).json.length, 4, "nadie pierde el acceso al bajar");
  const r = await t.pedir("POST", `${t.A}/usuarios`, { email: "c4@brisa.es", nombre: "Cuatro", contrasena: CLAVE, rol: "comercial" });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, "Tu plan Esencial incluye hasta 3 usuarios. Para añadir más, pasa a Asistente.");
  assert.equal(r.json.planNecesario, "asistente");
  assert.ok(await t.entrar("c3@brisa.es"), "los que ya estaban siguen entrando");
  await ponerPlan(t, "asistente");
  assert.equal((await t.pedir("POST", `${t.A}/usuarios`, { email: "c4@brisa.es", nombre: "Cuatro", contrasena: CLAVE, rol: "comercial" })).status, 200);
  assert.equal((await t.pedir("POST", `${t.A}/usuarios`, { email: "c5@brisa.es", nombre: "Cinco", contrasena: CLAVE, rol: "comercial" })).status, 409);
});

test("herramientas y prompt según el plan", async (tc) => {
  const t = await montar(tc);
  const nombres = (plan: any) => definicionesPara({ plan }).map((d) => d.name);
  assert.ok(nombres("agencia").includes("agendar_visita"));
  assert.ok(nombres("asistente").includes("agendar_visita"));
  assert.ok(!nombres("esencial").includes("agendar_visita"));
  assert.ok(!nombres("esencial").includes("ver_huecos_valoracion"));
  const ag = (await t.agencias.porId(t.demo.id))!;
  assert.doesNotMatch(promptSistema(ag, [], []), /Límites de esta agencia/);
  assert.match(promptSistema({ ...ag, plan: "esencial" }, [], []), /No puedes agendar visitas/);
});

test("acciones en bloque: plan Agencia; en los demás, 403 (borrar uno sigue en todos)", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola" }], [{ texto: "Hola" }], [{ texto: "Hola" }]]);
  const ids: string[] = [];
  for (const tel of ["600000001", "600000002", "600000003"]) ids.push((await t.post(t.A + "/sim/whatsapp", { telefono: tel, texto: "Hola" })).leadId);
  await t.motor.esperar();
  const [c1] = await t.repo.comerciales();

  const r = await t.pedir("POST", `${t.A}/clientes/lote`, { ids: ids.slice(0, 2), cambios: { comercialId: c1.id, temperatura: "caliente", estado: "cualificado" } });
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.cambiados, 2);
  const a = (await t.repo.lead(ids[0]))!;
  assert.equal(a.comercialId, c1.id);
  assert.equal(a.temperatura, "caliente");
  assert.equal(a.estado, "cualificado");
  assert.equal((await t.repo.lead(ids[2]))!.temperatura ?? null, null, "el no seleccionado no cambia");
  assert.equal((await t.pedir("POST", `${t.A}/clientes/lote`, { ids, cambios: {} })).status, 400);
  assert.equal((await t.pedir("POST", `${t.A}/clientes/lote`, { ids, cambios: { estado: "humano" } })).status, 400);

  await ponerPlan(t, "asistente");
  const no = await t.pedir("POST", `${t.A}/clientes/lote`, { ids, cambios: { temperatura: "frio" } });
  assert.equal(no.status, 403);
  assert.equal(no.json.planNecesario, "agencia");
  assert.equal((await t.pedir("POST", `${t.A}/clientes/borrar`, { ids: ids.slice(0, 2) })).status, 403);
  assert.equal((await t.pedir("POST", `${t.A}/clientes/borrar`, { ids: [ids[2]] })).json.borrados, 1);
  // La exportación de inmuebles sigue en todos los planes
  assert.equal((await t.pedir("GET", `${t.A}/inmuebles/exportar.csv`)).status, 200);
});
