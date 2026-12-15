import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { sumarMeses } from "../src/tiempo.js";

test("quejas: el asistente la registra, avisa a la administración (no al comercial) y para la conversación", async (tc) => {
  const guion: Parameters<typeof montar>[1] = [
    [{ herramienta: { nombre: "guardar_datos_lead", entrada: { nombre: "Laura", inmueble_ref: "BM-101", operacion: "compra" } } }],
    [{ texto: "¡Hola Laura!" }],
    [{ herramienta: { nombre: "registrar_queja", entrada: { categoria: "visita", resumen: "Marta llegó 40 minutos tarde a la visita y no avisó.", sobre_su_comercial: true } } }],
    [{ texto: "Siento mucho lo ocurrido. La responsable de la agencia te contactará personalmente." }],
  ];
  const t = await montar(tc, guion);
  const marta = (await t.repo.comerciales()).find((c) => c.nombre === "Marta Ruiz")!;
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "633333333", nombre: "Laura", texto: "Hola, el piso de Ruzafa" });
  await t.motor.esperar();
  assert.equal((await t.repo.lead(leadId))!.comercialId, marta.id);
  const antes = t.correos.length;

  await t.post(t.A + "/sim/whatsapp", { telefono: "633333333", texto: "Estoy muy molesta, ayer Marta llegó tardísimo" });
  await t.motor.esperar();
  const lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.estado, "humano", "la conversación queda parada");

  const [q] = await t.repo.solicitudes();
  assert.equal(q.tipo, "queja");
  assert.equal(q.categoria, "visita");
  assert.equal(q.sobreComercialId, marta.id);
  assert.equal(q.cliente, "Laura");
  assert.equal(q.estado, "abierta");

  const aviso = (await t.repo.avisos()).find((a) => a.tipo === "queja")!;
  assert.equal(aviso.comercialId, null);
  assert.match(aviso.texto, /sobre Marta Ruiz/);
  const emails = t.correos.slice(antes);
  assert.ok(emails.some((c) => c.para.includes("admin@brisa.es") && /Queja de un cliente/.test(c.asunto + c.texto)), "aviso a la administración");
  assert.equal(emails.some((c) => c.para.includes("marta@")), false, "no se avisa a la comercial de la que se quejan");

  // Los nuevos mensajes de Laura ya no los contesta el asistente
  await t.post(t.A + "/sim/whatsapp", { telefono: "633333333", texto: "¿Hola?" });
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 4);

  // Panel: la ve la administración y la resuelve con una nota
  const lista = (await t.pedir("GET", t.A + "/solicitudes")).json;
  assert.equal(lista.length, 1);
  assert.equal((await t.pedir("PUT", t.A + `/solicitudes/${q.id}`, { estado: "rara" })).status, 400);
  assert.equal((await t.pedir("PUT", t.A + `/solicitudes/${q.id}`, { estado: "resuelta", nota: "Llamada y disculpas; visita repetida con Javier." })).status, 200);
  const resuelta = (await t.repo.solicitudes())[0];
  assert.equal(resuelta.estado, "resuelta");
  assert.match(resuelta.nota!, /Javier/);
  assert.ok(resuelta.resueltaEn);
});

test("privacidad: la petición se registra con el plazo legal de un mes y sale en el resumen diario", async (tc) => {
  const guion: Parameters<typeof montar>[1] = [
    [{ herramienta: { nombre: "solicitud_privacidad", entrada: { derecho: "supresion", detalle: "Quiere que borremos todos sus datos." } } }],
    [{ texto: "Hemos recibido tu petición; la agencia te responderá en un plazo máximo de un mes." }],
  ];
  const t = await montar(tc, guion);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "644444444", nombre: "Pedro", texto: "Borrad mis datos, por favor" });
  await t.motor.esperar();

  const [s] = await t.repo.solicitudes(true);
  assert.equal(s.tipo, "privacidad");
  assert.equal(s.categoria, "supresion");
  assert.equal(s.plazo, "2027-01-14", "un mes desde hoy (14/12/2026)");
  assert.equal((await t.repo.lead(leadId))!.estado, "humano");
  assert.match((await t.repo.avisos()).find((a) => a.tipo === "privacidad")!.texto, /antes del 14\/01\/2027/);

  // Resumen diario
  await t.agencias.actualizar(t.demo.id, { modoDemo: false });
  t.mover(20 * 86_400_000); // 3 de enero: quedan 11 días
  await t.motor.seguimientosTodas();
  const resumen = t.correos.filter((c) => c.asunto.startsWith("Resumen del día")).at(-1)!;
  assert.match(resumen.asunto, /1 queja o petición pendiente/);
  assert.match(resumen.texto, /QUEJAS Y PRIVACIDAD SIN RESOLVER: 1/);
  assert.match(resumen.texto, /Privacidad \(supresion\) · Pedro · quedan 11 días de plazo/);

  // Un comercial no ve esta pestaña
  const javier = (await t.repo.comerciales()).find((c) => c.nombre === "Javier Soler")!;
  await t.usuarios.crear({ email: "javier@brisa.es", nombre: "Javier", contrasena: "contrasena-larga-1", rol: "comercial", agenciaId: t.demo.id, comercialId: javier.id } as any);
  const cookie = (await t.entrar("javier@brisa.es"))!;
  assert.equal((await t.pedir("GET", t.A + "/solicitudes", undefined, cookie)).status, 403);
});

test("sumarMeses respeta los meses cortos", () => {
  assert.equal(sumarMeses("2026-12-14", 1), "2027-01-14");
  assert.equal(sumarMeses("2026-01-31", 1), "2026-02-28");
  assert.equal(sumarMeses("2028-01-31", 1), "2028-02-29");
});
