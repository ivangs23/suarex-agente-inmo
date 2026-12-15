import { test } from "node:test";
import assert from "node:assert/strict";
import { huecosLibres } from "../src/calendario.js";
import { LUNES_10H } from "./ayudas.js";
import { montar, CLAVE } from "./montaje.js";

type T = Awaited<ReturnType<typeof montar>>;

const FOTO = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex"); // JPEG mínimo

/** Meta simulada: envíos con id y descarga de archivos (url temporal y bytes). */
function simularMeta(tc: import("node:test").TestContext) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.startsWith("https://lookaside.fbsbx.com/")) return new Response(FOTO, { status: 200, headers: { "content-type": "image/jpeg" } });
    if (u.startsWith("https://graph.facebook.com/") && !init?.method) {
      if (/\/media-roto$/.test(u)) return new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 });
      return new Response(JSON.stringify({ url: "https://lookaside.fbsbx.com/media/1", mime_type: "image/jpeg", file_size: FOTO.length }), { status: 200 });
    }
    if (u.startsWith("https://graph.facebook.com/")) return new Response(JSON.stringify({ messages: [{ id: "wamid.out" }] }), { status: 200 });
    return original(url, init);
  }) as typeof fetch;
  tc.after(() => {
    globalThis.fetch = original;
  });
}

async function webhook(t: T, mensaje: object) {
  const payload = { entry: [{ changes: [{ value: { metadata: { phone_number_id: "111" }, contacts: [{ wa_id: "34655000111", profile: { name: "Rafa" } }], messages: [{ from: "34655000111", ...mensaje }] } }] }] };
  const r = await fetch(t.base + "/webhooks/whatsapp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 100));
  await t.motor.esperar();
}

test("F3: el asistente ve la foto que manda el cliente, el equipo la abre en el panel y no se guarda en el historial", async (tc) => {
  simularMeta(tc);
  const t = await montar(tc, [[{ texto: "Gracias, veo el DNI." }], [{ texto: "No he podido abrirlo, ¿me lo reenvías?" }]]);
  await t.agencias.guardarWhatsApp(t.demo.id, { phoneNumberId: "111", token: "token" });
  await webhook(t, { id: "wamid.f1", type: "image", image: { id: "media-1", mime_type: "image/jpeg", caption: "Mi DNI" } });

  const peticion = JSON.stringify(t.modelo.peticiones[0].messages.at(-1));
  assert.match(peticion, /"type":"image"/);
  assert.match(peticion, new RegExp(FOTO.toString("base64").slice(0, 20)));
  assert.match(peticion, /Mi DNI/);
  const [lead] = await t.repo.leads();
  const historial = JSON.stringify(await t.repo.historial(lead.id));
  assert.doesNotMatch(historial, new RegExp(FOTO.toString("base64").slice(0, 20)), "los bytes no se guardan en el historial");
  assert.match(historial, /un archivo \(foto\)/);

  const m = lead.mensajes.find((x) => x.de === "lead")!;
  assert.equal(m.texto, "Mi DNI");
  const adj = m.adjuntos![0] as any;
  assert.equal(adj.tipo, "archivo");
  const r = await fetch(`${t.base}${t.A}/archivos/${adj.id}`, { headers: { Cookie: (await t.entrar("admin@brisa.es"))! } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), FOTO);
  assert.equal((await fetch(`${t.base}${t.A}/archivos/${adj.id}`)).status, 401, "sin sesión no se ve");

  // Si la descarga falla, el asistente lo sabe y no se rompe nada
  await webhook(t, { id: "wamid.f2", type: "document", document: { id: "media-roto", mime_type: "application/pdf", filename: "nomina.pdf" } });
  assert.match(JSON.stringify(t.modelo.peticiones[1].messages.at(-1)), /No se ha podido descargar/);
});

test("F4: unas horas después de la visita pregunta qué le pareció y guarda la respuesta", async (tc) => {
  const guion: Parameters<typeof montar>[1] = [];
  const t = await montar(tc, guion);
  const marta = (await t.repo.comerciales()).find((c) => c.nombre === "Marta Ruiz")!.id;
  const huecos = huecosLibres(t.demo.config, marta, [], LUNES_10H);
  guion.push(
    [{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: huecos[0].inicio } } }],
    [{ texto: "Reservado." }],
    [{ texto: "¡Hola Laura! ¿Qué te pareció el piso?" }],
    [{ herramienta: { nombre: "registrar_opinion_visita", entrada: { opinion: "Le encantó la luz, la cocina pequeña", interes: "alto", siguiente: "oferta" } } }],
    [{ texto: "¡Genial! Marta te llama para hablar de la oferta." }],
  );
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "612000111", nombre: "Laura", texto: "Quiero ver el BM-101" });
  await t.motor.esperar();
  const [v] = await t.repo.visitas();

  assert.deepEqual(await t.motor.trasVisitas(t.demo.id), [], "aún no ha pasado");
  // La visita es el lunes a las 13:00: tres horas después de acabar, la ventana de WhatsApp sigue abierta
  t.mover(Date.parse(v.fin) - LUNES_10H.getTime() + 3 * 3_600_000 + 60_000);
  const preguntadas = await t.motor.trasVisitas(t.demo.id);
  await t.motor.esperar();
  assert.deepEqual(preguntadas, [v.id]);
  assert.deepEqual(await t.motor.trasVisitas(t.demo.id), [], "solo se pregunta una vez");
  assert.match(JSON.stringify(t.modelo.peticiones[2].messages.at(-1)), /preguntando qué le pareció/);
  let lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.mensajes.at(-1)!.texto, "¡Hola Laura! ¿Qué te pareció el piso?");

  await t.post(t.A + "/sim/whatsapp", { telefono: "612000111", texto: "Me encantó la luz, la cocina es pequeña. Quiero hacer una oferta" });
  await t.motor.esperar();
  lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.estado, "humano", "una oferta la lleva una persona");
  assert.equal(lead.temperatura, "caliente");
  const [visita] = await t.repo.visitas();
  assert.equal(visita.opinion, "Le encantó la luz, la cocina pequeña");
  assert.equal(visita.resultado, "hecha");
  const aviso = (await t.repo.avisos()).find((a) => /Tras la visita a BM-101/.test(a.texto))!;
  assert.equal(aviso.urgencia, "alta");
  assert.match(aviso.texto, /quiere hacer una oferta/);
});

test("F4: no pregunta si el comercial marcó «No vino» ni por visitas de hace días", async (tc) => {
  const guion: Parameters<typeof montar>[1] = [];
  const t = await montar(tc, guion);
  const marta = (await t.repo.comerciales()).find((c) => c.nombre === "Marta Ruiz")!.id;
  const huecos = huecosLibres(t.demo.config, marta, [], LUNES_10H);
  guion.push([{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: huecos[0].inicio } } }], [{ texto: "Reservado." }]);
  await t.post(t.A + "/sim/whatsapp", { telefono: "612000111", nombre: "Laura", texto: "Quiero ver el BM-101" });
  await t.motor.esperar();
  const [v] = await t.repo.visitas();
  await t.repo.marcarResultadoVisita(v.id, "no_vino");
  t.mover(Date.parse(v.fin) - LUNES_10H.getTime() + 4 * 3_600_000);
  assert.deepEqual(await t.motor.trasVisitas(t.demo.id), []);
  await t.repo.marcarResultadoVisita(v.id, null);
  t.mover(3 * 86_400_000);
  assert.deepEqual(await t.motor.trasVisitas(t.demo.id), [], "de hace más de 48 h no se pregunta");
});

test("F5: un propietario deja los datos de su vivienda y agenda una visita de valoración", async (tc) => {
  const guion: Parameters<typeof montar>[1] = [];
  const t = await montar(tc, guion);
  const marta = (await t.repo.comerciales()).find((c) => c.nombre === "Marta Ruiz")!.id;
  const huecos = huecosLibres(t.demo.config, marta, [], LUNES_10H);
  guion.push(
    [{ herramienta: { nombre: "registrar_propietario", entrada: { operacion: "venta", m2: 90, habitaciones: 3, plazo: "este año" } } }],
    [{ texto: "¡Genial! ¿Me das la dirección?" }],
    [{ herramienta: { nombre: "agendar_valoracion", entrada: { inicio: huecos[0].inicio } } }],
    [{ herramienta: { nombre: "registrar_propietario", entrada: { operacion: "venta", direccion: "C/ Sueca 12, 3º" } } }, { herramienta: { nombre: "ver_huecos_valoracion", entrada: {} } }],
    [{ herramienta: { nombre: "agendar_valoracion", entrada: { inicio: huecos[0].inicio } } }],
    [{ texto: "Listo, te visitamos el lunes." }],
  );
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "633000111", nombre: "Carmen", texto: "Quiero vender mi piso, 90 m2, 3 habitaciones" });
  await t.motor.esperar();
  await t.post(t.A + "/sim/whatsapp", { telefono: "633000111", texto: "C/ Sueca 12, 3º. El lunes me va bien" });
  await t.motor.esperar();

  const errorSinDireccion = (t.modelo.peticiones[3].messages.at(-1)!.content as any[])[0];
  assert.equal(errorSinDireccion.is_error, true);
  assert.match(errorSinDireccion.content, /Falta la dirección/);
  const lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.cualificacion.propietario_direccion, "C/ Sueca 12, 3º");
  assert.equal(lead.cualificacion.propietario_m2, "90");
  assert.equal(lead.estado, "visita_agendada");
  const [v] = await t.repo.visitas();
  assert.equal(v.ref, "VALORACION");
  assert.equal(v.inicio, huecos[0].inicio);
  const aviso = (await t.repo.avisos()).find((a) => a.tipo === "captacion")!;
  assert.match(aviso.texto, /Valoración agendada: Carmen .* quiere vender · C\/ Sueca 12, 3º · 90 m² · 3 hab\./);
  assert.equal(aviso.urgencia, "alta");

  // Al propietario no se le pregunta «qué te pareció el piso»
  t.mover(Date.parse(v.fin) - LUNES_10H.getTime() + 4 * 3_600_000);
  assert.deepEqual(await t.motor.trasVisitas(t.demo.id), []);
  assert.ok(CLAVE);
});
