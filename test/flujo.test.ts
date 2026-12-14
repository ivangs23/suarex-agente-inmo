import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { crearApp } from "../src/app.js";
import { Store } from "../src/store.js";
import { huecosLibres } from "../src/calendario.js";
import { cargarAgencia } from "../src/config.js";
import { modeloFalso, LUNES_10H } from "./ayudas.js";

async function montar(tc: TestContext, guion: Parameters<typeof modeloFalso>[0]) {
  let ahora = LUNES_10H;
  const modelo = modeloFalso(guion);
  const store = new Store(null);
  const { app, motor } = crearApp({ store, llamar: modelo.llamar, ahora: () => ahora, agruparMs: 30 });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (ruta: string, cuerpo: unknown) => {
    const r = await fetch(base + ruta, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
    assert.ok(r.ok, `${ruta} -> ${r.status}`);
    return r.json();
  };
  const fin = async () => {
    await motor.esperar();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  };
  tc.after(fin);
  return { modelo, store, motor, post, base, mover: (ms: number) => (ahora = new Date(ahora.getTime() + ms)) };
}

const LAURA = { portal: "idealista", ref: "BM-101", nombre: "Laura Gómez", email: "laura@example.com", telefono: "612 345 678", mensaje: "¿Sigue disponible? Quiero verlo esta semana." };

test("lead de portal: responde por email, guarda datos y abre WhatsApp con plantilla", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "ver_inmueble", entrada: { ref: "BM-101" } } }, { herramienta: { nombre: "guardar_datos_lead", entrada: { inmueble_ref: "BM-101", operacion: "compra" } } }],
    [{ texto: "Asunto: Re: Tu consulta\n\nHola Laura, soy Lucía, el asistente automático... Sigue disponible." }],
  ]);
  const { leadId } = await t.post("/api/sim/portal", LAURA);
  const lead = t.store.lead(leadId)!;
  assert.equal(lead.origen, "idealista");
  assert.equal(lead.comercialId, "marta");
  assert.equal(lead.estado, "conversando");
  assert.equal(lead.cualificacion.operacion, "compra");

  const [entrada, respuesta, plantilla] = lead.mensajes;
  assert.equal(entrada.de, "lead");
  assert.equal(respuesta.de, "agente");
  assert.equal(respuesta.canal, "email");
  assert.equal(respuesta.asunto, "Re: Tu consulta sobre Piso reformado con balcón en Ruzafa (BM-101)");
  assert.match(respuesta.texto, /^Hola Laura/, "quita la línea de asunto que añada el modelo");
  assert.equal(plantilla.canal, "whatsapp");
  assert.equal(plantilla.plantilla, "primer_contacto_lead");
  assert.match(plantilla.texto, /^Hola Laura, soy Lucía/);
  assert.ok(lead.primeraRespuestaEn);

  // La petición al modelo lleva lo necesario
  const p = t.modelo.peticiones[0];
  assert.equal(p.model, "claude-opus-5-5");
  assert.equal(p.fallbacks, "default");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(p.tools?.length, 7);
  const sistema = (p.system as { text: string; cache_control: unknown }[])[0];
  assert.ok(sistema.cache_control, "el prompt de sistema se cachea");
  assert.doesNotMatch(sistema.text, /2026/, "el prompt de sistema no lleva la fecha (rompería la caché)");
  const primerUsuario = JSON.stringify(p.messages[0]);
  assert.match(primerUsuario, /\[Canal: email · lunes, 14 de diciembre de 2026/);
  assert.match(primerUsuario, /portal idealista por el inmueble BM-101/);
  // Segunda llamada: resultados de las dos herramientas en un único mensaje
  const ultimo = t.modelo.peticiones[1].messages.at(-1)!;
  assert.equal(ultimo.role, "user");
  assert.equal((ultimo.content as unknown[]).length, 2);
});

test("WhatsApp: agrupa mensajes seguidos, ofrece huecos reales y agenda la visita", async (tc) => {
  const agencia = cargarAgencia();
  const huecos = huecosLibres(agencia, "marta", [], LUNES_10H);
  const t = await montar(tc, [
    // Turno 1 (dos mensajes agrupados)
    [{ herramienta: { nombre: "guardar_datos_lead", entrada: { nombre: "Laura Gómez", inmueble_ref: "BM-101", operacion: "compra", presupuesto: "hasta 300.000 €", plazo: "1-2 meses", financiacion: "hipoteca preaprobada", temperatura: "caliente" } } }, { herramienta: { nombre: "ver_huecos_visita", entrada: { ref: "BM-101" } } }],
    [{ texto: `Te puedo ofrecer ${huecos[0].texto} o ${huecos[1].texto}. ¿Cuál te va mejor?` }],
    // Turno 2
    [{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: huecos[1].inicio } } }],
    [{ herramienta: { nombre: "avisar_comercial", entrada: { resumen: "Laura, compra, caliente. Visita agendada.", urgencia: "normal" } } }],
    [{ texto: "¡Hecho! Te espera Marta." }],
  ]);
  const tel = "+34 612 345 678";
  await t.post("/api/sim/whatsapp", { telefono: tel, nombre: "Laura", texto: "Hola, ¿el piso de Ruzafa sigue?" });
  const { leadId } = await t.post("/api/sim/whatsapp", { telefono: "612345678", texto: "Busco comprar, hasta 300.000, con hipoteca preaprobada, en 1-2 meses" });
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 2, "los dos mensajes se responden en un solo turno");
  assert.equal(t.store.leads().length, 1, "el mismo teléfono en otro formato es el mismo contacto");
  const enviado = JSON.stringify(t.modelo.peticiones[0].messages[0]);
  assert.match(enviado, /sigue\?.*\\nBusco comprar/);

  await t.post("/api/sim/whatsapp", { telefono: tel, texto: "El segundo me va bien" });
  await t.motor.esperar();
  const lead = t.store.lead(leadId)!;
  assert.equal(lead.estado, "visita_agendada");
  assert.equal(lead.temperatura, "caliente");
  const [visita] = t.store.visitas();
  assert.equal(visita.inicio, huecos[1].inicio);
  assert.equal(visita.comercialId, "marta");
  assert.deepEqual(t.store.avisos().map((a) => a.tipo).sort(), ["resumen", "visita"]);
  assert.equal(lead.mensajes.at(-1)!.texto, "¡Hecho! Te espera Marta.");

  const estado = await (await fetch(t.base + "/api/estado")).json();
  assert.equal(estado.metricas.visitas, 1);
  assert.equal(estado.metricas.calientes, 1);
  assert.equal(estado.leads[0].historial, undefined, "el historial del modelo no se expone en la API");
});

test("no deja agendar sin teléfono y le devuelve el error al modelo", async (tc) => {
  const huecos = huecosLibres(cargarAgencia(), "marta", [], LUNES_10H);
  const t = await montar(tc, [
    [{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: huecos[0].inicio } } }],
    [{ texto: "Para reservarte la visita necesito tu nombre y un teléfono." }],
  ]);
  await t.post("/api/sim/email", { de: "pepe@example.com", asunto: "Piso Ruzafa", texto: "Quiero verlo mañana a primera hora" });
  await t.motor.esperar();
  const resultado = (t.modelo.peticiones[1].messages.at(-1)!.content as any[])[0];
  assert.equal(resultado.is_error, true);
  assert.match(resultado.content, /nombre y el teléfono/);
  assert.equal(t.store.visitas().length, 0);
});

test("paso a persona: el agente se calla, avisa y el comercial puede responder y devolverlo", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "pasar_a_humano", entrada: { motivo: "Quiere negociar el precio", resumen: "Ofrece 260.000 por BM-101" } } }],
    [{ texto: "Un compañero te escribe en breve." }],
    [{ texto: "Perfecto, cuéntame qué más necesitas." }],
  ]);
  const { leadId } = await t.post("/api/sim/whatsapp", { telefono: "600111222", nombre: "Pedro", texto: "¿Aceptaríais 260.000?" });
  await t.motor.esperar();
  assert.equal(t.store.lead(leadId)!.estado, "humano");
  await t.post("/api/sim/whatsapp", { telefono: "600111222", texto: "¿Hola?" });
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 2, "no llama al modelo mientras lo lleva una persona");
  assert.equal(t.store.avisos().filter((a) => a.urgencia === "alta").length, 2);

  await t.post(`/api/leads/${leadId}/responder`, { texto: "Hola Pedro, soy Marta. Lo consulto con la propiedad." });
  await t.post(`/api/leads/${leadId}/devolver`, {});
  await t.post("/api/sim/whatsapp", { telefono: "600111222", texto: "Gracias. ¿Tiene trastero?" });
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 3);
  assert.match(JSON.stringify(t.modelo.peticiones[2].messages), /un comercial de la agencia ha escrito al contacto/);
});

test("seguimientos: email con el modelo; WhatsApp fuera de 24 h con plantilla", async (tc) => {
  const t = await montar(tc, [
    [{ texto: "Hola, te cuento..." }], // respuesta al email
    [{ texto: "Hola, te escribo..." }], // respuesta al WhatsApp
    [{ texto: "¿Pudiste ver la info? Si quieres te propongo hora." }], // seguimiento por email
  ]);
  await t.post("/api/sim/email", { de: "ana@example.com", nombre: "Ana", asunto: "Consulta", texto: "Info del ático" });
  const { leadId: wa } = await t.post("/api/sim/whatsapp", { telefono: "699000111", nombre: "Rosa", texto: "Hola" });
  await t.motor.esperar();

  assert.deepEqual(await t.motor.seguimientos(), [], "aún no toca");
  t.mover(25 * 3_600_000);
  const enviados = await t.motor.seguimientos();
  assert.equal(enviados.length, 2);
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 3, "la plantilla de WhatsApp no gasta llamada al modelo");
  const ultimoWa = t.store.lead(wa)!.mensajes.at(-1)!;
  assert.equal(ultimoWa.plantilla, "seguimiento_visita");
  assert.match(JSON.stringify(t.modelo.peticiones[2].messages.at(-1)), /Es el seguimiento 1 de 3/);
});

test("BAJA en WhatsApp descarta el contacto y no responde", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola" }]]);
  const { leadId } = await t.post("/api/sim/whatsapp", { telefono: "611000000", texto: "Hola" });
  await t.motor.esperar();
  await t.post("/api/sim/whatsapp", { telefono: "611000000", texto: "BAJA" });
  await t.motor.esperar();
  assert.equal(t.store.lead(leadId)!.estado, "descartado");
  assert.equal(t.modelo.consumidos(), 1);
});
