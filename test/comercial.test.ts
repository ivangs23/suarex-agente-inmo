import { test } from "node:test";
import assert from "node:assert/strict";
import { montar, CLAVE } from "./montaje.js";

type T = Awaited<ReturnType<typeof montar>>;

async function idMarta(t: T) {
  return (await t.repo.comerciales()).find((c) => c.nombre === "Marta Ruiz")!.id;
}

test("F1: pasadas 24 h el comercial no puede escribir libre, pero sí con una plantilla aprobada", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Rosa, ¿qué buscas?" }]]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "699000111", nombre: "Rosa García", texto: "Hola" });
  await t.motor.esperar();
  await t.post(`${t.A}/leads/${leadId}/pasar-a-persona`, {});

  let estado = (await t.pedir("GET", t.A + "/estado")).json;
  assert.equal(estado.leads[0].fueraDeVentana, false);
  const nombres = estado.agencia.plantillas.map((p: any) => p.nombre).sort();
  assert.deepEqual(nombres, ["opinion_visita", "primer_contacto_lead", "seguimiento_visita"], "las que llevan día o precio no se envían a mano");

  t.mover(25 * 3_600_000);
  estado = (await t.pedir("GET", t.A + "/estado")).json;
  assert.equal(estado.leads[0].fueraDeVentana, true);
  const libre = await t.pedir("POST", `${t.A}/leads/${leadId}/responder`, { texto: "¿Sigues buscando?" });
  assert.equal(libre.status, 400);

  assert.equal((await t.pedir("POST", `${t.A}/leads/${leadId}/plantilla`, { nombre: "recordatorio_visita" })).status, 400);
  assert.equal((await t.pedir("POST", `${t.A}/leads/${leadId}/plantilla`, { nombre: "seguimiento_visita" })).status, 200);
  await t.motor.esperar();
  const lead = (await t.repo.lead(leadId))!;
  const ultimo = lead.mensajes.at(-1)!;
  assert.equal(ultimo.de, "comercial");
  assert.equal(ultimo.plantilla, "seguimiento_visita");
  assert.match(ultimo.texto, /^Hola Rosa, soy Lucía/);
  assert.match(JSON.stringify(await t.repo.historial(leadId)), /Admin Brisa, de la agencia, ha escrito al contacto por WhatsApp con la plantilla/);
});

test("F2: apuntar un contacto a mano, con nota y WhatsApp de primer contacto; sin duplicados", async (tc) => {
  const t = await montar(tc);
  const marta = await idMarta(t);
  assert.equal((await t.pedir("POST", t.A + "/leads", { nombre: "Sin datos" })).status, 400, "hace falta teléfono o email");
  assert.equal((await t.pedir("POST", t.A + "/leads", { nombre: "Luis", email: "luis@example.com", plantilla: "seguimiento_visita" })).status, 400, "WhatsApp sin teléfono");

  const r = await t.pedir("POST", t.A + "/leads", { nombre: "Luis Pérez", telefono: "622 333 444", inmuebleRef: "BM-101", comercialId: marta, nota: "Llamó por el ático", plantilla: "seguimiento_visita" });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  await t.motor.esperar();
  const lead = (await t.repo.lead(r.json.leadId))!;
  assert.equal(lead.origen, "a mano");
  assert.equal(lead.canal, "whatsapp");
  assert.equal(lead.comercialId, marta);
  assert.equal(lead.inmuebleRef, "BM-101");
  assert.deepEqual(lead.mensajes.map((m) => m.de), ["sistema", "comercial"]);
  assert.equal(lead.mensajes[1].plantilla, "seguimiento_visita");
  const notas = (await t.pedir("GET", `${t.A}/leads/${lead.id}/notas`)).json;
  assert.match(JSON.stringify(notas), /Llamó por el ático/);

  const otra = await t.pedir("POST", t.A + "/leads", { nombre: "Luis", telefono: "+34622333444" });
  assert.equal(otra.status, 409);
  assert.equal(otra.json.leadId, lead.id);
  assert.equal((await t.repo.leads()).length, 1);

  // Un comercial que apunta a alguien se lo queda si no elige a otro
  await t.post(t.A + "/usuarios", { email: "marta@brisa.es", nombre: "Marta", contrasena: CLAVE, rol: "comercial", comercialId: marta });
  const cMarta = (await t.entrar("marta@brisa.es"))!;
  // Así lo manda el formulario: los campos vacíos llegan como ""
  const r2 = await t.pedir("POST", t.A + "/leads", { nombre: "Eva", email: "eva@example.com", telefono: "", inmuebleRef: "", comercialId: "", nota: "", plantilla: "" }, cMarta);
  assert.equal(r2.status, 201);
  const eva = (await t.repo.lead(r2.json.leadId))!;
  assert.equal(eva.comercialId, marta);
  assert.equal(eva.canal, "email");
});

test("F6: sugerir respuesta redacta un borrador sin enviar nada; respuestas rápidas en la configuración", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Ana, ¿compra o alquiler?" }], [{ texto: "Hola Ana, soy Admin. Te propongo verlo el jueves a las 17:00." }]]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "600000001", nombre: "Ana", texto: "Hola, me interesa el BM-101" });
  await t.motor.esperar();
  await t.post(`${t.A}/leads/${leadId}/pasar-a-persona`, {});
  const antes = (await t.repo.lead(leadId))!.mensajes.length;
  const historialAntes = (await t.repo.historial(leadId)).length;

  const r = await t.post(`${t.A}/leads/${leadId}/sugerir`, {});
  assert.match(r.texto, /jueves a las 17:00/);
  assert.equal((await t.repo.lead(leadId))!.mensajes.length, antes, "no envía nada");
  assert.equal((await t.repo.historial(leadId)).length, historialAntes, "no toca el historial del asistente");
  const peticion = t.modelo.peticiones[1];
  assert.equal(peticion.tools, undefined, "sin herramientas");
  assert.match(JSON.stringify(peticion.messages), /me interesa el BM-101/);
  assert.match(JSON.stringify(peticion.messages), /Admin Brisa/);

  const { config, nombre } = (await t.pedir("GET", t.A + "/config")).json;
  const rapidas = [{ titulo: "Documentación alquiler", texto: "DNI y las 3 últimas nóminas." }];
  assert.equal((await t.pedir("PUT", t.A + "/config", { nombre, config: { ...config, respuestasRapidas: rapidas } })).status, 200);
  assert.deepEqual((await t.pedir("GET", t.A + "/estado")).json.agencia.respuestasRapidas, rapidas);
});
