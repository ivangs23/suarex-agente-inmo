import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { costeUsd } from "../src/consumo.js";

test("Mejora 3: la lista lleva solo el último mensaje y la conversación se pide al abrirla", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Rosa, ¿qué buscas?" }]]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "699000111", nombre: "Rosa García", texto: "Hola" });
  await t.motor.esperar();
  const estado = (await t.pedir("GET", t.A + "/estado")).json;
  const l = estado.leads.find((x: any) => x.id === leadId);
  assert.equal(l.mensajes.length, 1);
  assert.equal(l.mensajes[0].texto, "Hola Rosa, ¿qué buscas?");
  assert.equal(l.nMensajes, 2);
  assert.equal(l.contestado, true);
  assert.ok(l.version);

  const det = (await t.pedir("GET", `${t.A}/leads/${leadId}`)).json;
  assert.deepEqual(det.mensajes.map((m: any) => m.de), ["lead", "agente"]);
  assert.equal(det.version, l.version);
  assert.equal(det.fueraDeVentana, false);
  assert.equal((await t.pedir("GET", `${t.A}/leads/00000000-0000-0000-0000-000000000000`)).status, 404);
});

test("F9: buscar contactos por nombre, teléfono, email o referencia", async (tc) => {
  const t = await montar(tc);
  await t.post(t.A + "/leads", { nombre: "Luis Pérez", telefono: "622 333 444", inmuebleRef: "BM-101" });
  await t.post(t.A + "/leads", { nombre: "Ana Gómez", email: "ana@example.com" });
  const buscar = async (q: string) => (await t.pedir("GET", `${t.A}/buscar?q=${encodeURIComponent(q)}`)).json.map((l: any) => l.nombre).sort();
  assert.deepEqual(await buscar("luis"), ["Luis Pérez"]);
  assert.deepEqual(await buscar("333 44"), ["Luis Pérez"]);
  assert.deepEqual(await buscar("example"), ["Ana Gómez"]);
  assert.deepEqual(await buscar("bm-101"), ["Luis Pérez"]);
  assert.deepEqual(await buscar("l"), [], "hace falta al menos 2 letras");
});

test("F8: el chat de prueba responde con la cartera real pero no agenda, no avisa y no sale en la lista", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: "2026-12-14T12:00:00.000Z" } } }],
    [{ texto: "¡Hecho! Te espero el lunes a las 13:00." }],
    [{ herramienta: { nombre: "pasar_a_humano", entrada: { motivo: "Quiere hablar con alguien", resumen: "prueba" } } }],
    [{ texto: "Te paso con un compañero." }],
  ]);
  assert.deepEqual((await t.pedir("GET", t.A + "/prueba")).json.mensajes, []);
  assert.equal((await t.pedir("POST", t.A + "/prueba", { texto: "  " })).status, 400);

  const r = await t.pedir("POST", t.A + "/prueba", { texto: "Quiero ver el BM-101 el lunes a la 13:00" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.respuesta, "¡Hecho! Te espero el lunes a las 13:00.");
  assert.deepEqual(r.json.mensajes.map((m: any) => m.de), ["lead", "agente"]);
  const resultado = JSON.stringify(t.modelo.peticiones[1].messages.at(-1));
  assert.match(resultado, /Chat de prueba/);
  assert.match(resultado, /confirmacion/);

  await t.post(t.A + "/prueba", { texto: "Quiero hablar con una persona" });
  await t.motor.esperar();

  assert.equal((await t.repo.visitas()).length, 0, "no agenda de verdad");
  assert.equal((await t.repo.avisos()).length, 0, "no avisa a nadie");
  assert.equal(t.correos.length, 0);
  const estado = (await t.pedir("GET", t.A + "/estado")).json;
  assert.equal(estado.leads.length, 0, "no sale en Conversaciones");
  const [adm] = await t.db.query("select id from usuarios where email = $1", ["admin@brisa.es"]);
  const prueba = (await t.repo.leadDePrueba(adm.id))!;
  assert.notEqual(prueba.estado, "humano", "sigue respondiendo en la prueba");

  assert.equal((await t.pedir("GET", t.A + "/prueba")).json.mensajes.length, 4);
  await t.pedir("DELETE", t.A + "/prueba", {});
  assert.deepEqual((await t.pedir("GET", t.A + "/prueba")).json.mensajes, []);
});

test("F10: el panel de SuarEx ve el uso y el gasto del mes por agencia; las agencias no", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Rosa" }], [{ texto: "Respuesta de prueba" }]]);
  await t.post(t.A + "/sim/whatsapp", { telefono: "699000111", nombre: "Rosa García", texto: "Hola" });
  await t.motor.esperar();
  await t.post(t.A + "/prueba", { texto: "Hola" });

  assert.equal((await t.pedir("GET", "/api/admin/uso")).status, 403);
  const yo = (await t.entrar("yo@suarex.es"))!;
  const r = await t.pedir("GET", "/api/admin/uso", undefined, yo);
  assert.equal(r.status, 200);
  assert.equal(r.json.mes, "2026-12");
  const u = r.json.agencias.find((a: any) => a.agenciaId === t.demo.id);
  assert.equal(u.contactosNuevos, 1, "la prueba no cuenta como contacto");
  assert.equal(u.mensajesClientes, 1);
  assert.equal(u.mensajesAsistente, 1);
  assert.equal(u.llamadas, 2, "el gasto de la prueba sí cuenta");
  assert.equal(u.tokens, 40);
  assert.ok(Math.abs(u.costeUsd - costeUsd({ modelo: "claude-opus-5-5", entrada: 20, salida: 20, cacheLectura: 0, cacheEscritura: 0 })) < 1e-9);

  const otro = (await t.pedir("GET", "/api/admin/uso?mes=2026-11", undefined, yo)).json;
  assert.equal(otro.agencias.find((a: any) => a.agenciaId === t.demo.id).llamadas, 0);
});

test("Coste: precios por millón de tokens con caché", () => {
  assert.equal(costeUsd({ modelo: "claude-opus-5-5", entrada: 1_000_000, salida: 1_000_000, cacheLectura: 1_000_000, cacheEscritura: 1_000_000 }), 4 + 20 + 0.2 + 5);
});
