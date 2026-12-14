import test from "node:test";
import assert from "node:assert/strict";
import { montar, CLAVE } from "./montaje.js";

async function preparar(tc: Parameters<typeof montar>[0]) {
  const t = await montar(tc);
  const comerciales = await t.repo.comerciales();
  const marta = comerciales.find((c) => c.nombre === "Marta Ruiz")!;
  const lead = await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", nombre: "Laura", telefono: "+34 612 345 678", inmuebleRef: "BM-101", comercialId: marta.id });
  return { t, marta, lead };
}

test("cada aviso llega por email al comercial con el enlace a la conversación", async (tc) => {
  const { t, marta, lead } = await preparar(tc);
  await t.repo.crearAviso({ leadId: lead.id, comercialId: marta.id, tipo: "visita", urgencia: "normal", texto: "Visita agendada el martes a las 17:00" });
  await t.motor.esperar();
  assert.equal(t.correos.length, 1);
  const c = t.correos[0];
  assert.equal(c.para, marta.email);
  assert.match(c.asunto, /Visita agendada: Laura/);
  assert.match(c.texto, /martes a las 17:00/);
  assert.match(c.texto, /\+34 612 345 678/);
  assert.match(c.texto, new RegExp(`/app\\?agencia=${t.demo.id}&lead=${lead.id}`));
  assert.match(c.nombreRemitente, /Brisa/);

  // Sin comercial con email, va a los administradores de la agencia
  await t.repo.guardarComercial({ ...marta, email: "" });
  await t.repo.crearAviso({ leadId: lead.id, comercialId: marta.id, tipo: "humano", urgencia: "alta", texto: "Quiere negociar el precio" });
  await t.motor.esperar();
  assert.equal(t.correos[1].para, "admin@brisa.es");
  assert.match(t.correos[1].asunto, /^⚠ Te necesita/);
});

test("calendario del comercial: URL secreta con sus visitas, y cancelar libera el hueco", async (tc) => {
  const { t, marta, lead } = await preparar(tc);
  await t.repo.actualizarLead(lead.id, { estado: "visita_agendada" });
  const v = await t.repo.crearVisita({ leadId: lead.id, ref: "BM-101", comercialId: marta.id, inicio: "2026-12-15T16:00:00.000Z", fin: "2026-12-15T16:45:00.000Z" });

  const { url } = await t.post(`${t.A}/comerciales/${marta.id}/calendario`, {});
  const ruta = new URL(url).pathname;
  assert.match(ruta, /^\/calendario\/[\w-]{20,}\.ics$/);
  assert.equal((await t.post(`${t.A}/comerciales/${marta.id}/calendario`, {})).url, url, "la URL se mantiene");

  const r = await fetch(t.base + ruta);
  assert.match(r.headers.get("content-type")!, /text\/calendar/);
  const ics = await r.text();
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART:20261215T160000Z/);
  assert.match(ics, /SUMMARY:Visita BM-101 · Laura/);
  assert.ok(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75), "líneas plegadas a 75 octetos");
  assert.equal((await fetch(t.base + "/calendario/inventado.ics")).status, 404);

  // Otra agencia no puede cancelar la visita
  const otra = await t.agencias.crear({ nombre: "Otra" });
  await t.usuarios.crear({ email: "otra@x.es", nombre: "Otra", contrasena: CLAVE, rol: "admin", agenciaId: otra.id });
  const cookieOtra = (await t.entrar("otra@x.es"))!;
  assert.equal((await t.pedir("POST", `/api/agencias/${otra.id}/visitas/${v.id}/cancelar`, {}, cookieOtra)).status, 404);

  await t.post(`${t.A}/visitas/${v.id}/cancelar`, {});
  assert.equal((await t.repo.visitas()).length, 0);
  assert.equal((await t.repo.lead(lead.id))!.estado, "cualificado");
  assert.match((await t.repo.lead(lead.id))!.mensajes.at(-1)!.texto, /cancelada desde el panel/);
  assert.doesNotMatch(await (await fetch(t.base + ruta)).text(), /BEGIN:VEVENT/);

  // Regenerar invalida la URL anterior
  const nueva = (await t.post(`${t.A}/comerciales/${marta.id}/calendario`, { nuevo: true })).url;
  assert.notEqual(nueva, url);
  assert.equal((await fetch(t.base + ruta)).status, 404);
});

test("cambiar la contraseña pide la actual y cierra las sesiones", async (tc) => {
  const t = await montar(tc);
  const mal = await t.pedir("POST", "/api/yo/contrasena", { actual: "otra-cosa-larga", contrasena: "nueva-contrasena-1" });
  assert.equal(mal.status, 400);
  assert.equal((await t.pedir("POST", "/api/yo/contrasena", { actual: CLAVE, contrasena: "corta" })).status, 400);
  assert.equal((await t.pedir("POST", "/api/yo/contrasena", { actual: CLAVE, contrasena: "nueva-contrasena-1" })).status, 200);
  assert.equal((await t.pedir("GET", "/api/yo")).status, 401, "la sesión anterior ya no vale");
  assert.equal(await t.entrar("admin@brisa.es"), null);
  assert.ok(await t.entrar("admin@brisa.es", "nueva-contrasena-1"));
});

test("recordatorio de la visita: plantilla fuera de la ventana de WhatsApp, email, una sola vez", async (tc) => {
  const { t, marta, lead } = await preparar(tc);
  const T0 = t.motor.repo(t.demo.id).reloj();
  await t.repo.anadirMensaje(lead.id, { de: "lead", canal: "whatsapp", texto: "¿Se puede ver?" });
  const horas = (h: number) => new Date(T0.getTime() + h * 3_600_000).toISOString();
  await t.repo.crearVisita({ leadId: lead.id, ref: "BM-101", comercialId: marta.id, inicio: horas(48), fin: horas(48.75) });
  const email = await t.repo.crearLead({ canal: "email", origen: "idealista", nombre: "Ana Ferrer", email: "ana@x.com", comercialId: marta.id });
  await t.repo.crearVisita({ leadId: email.id, ref: "BM-102", comercialId: marta.id, inicio: horas(50), fin: horas(50.75) });

  // Todavía faltan más de 24 h: nada
  assert.deepEqual(await t.motor.recordatorios(t.demo.id), []);

  t.mover(30 * 3_600_000); // faltan 18 y 20 h; el último WhatsApp del cliente fue hace 30 h
  const enviados = await t.motor.recordatorios(t.demo.id);
  await t.motor.esperar();
  assert.equal(enviados.length, 2);
  const wa = (await t.repo.lead(lead.id))!.mensajes.at(-1)!;
  assert.equal(wa.plantilla, "recordatorio_visita", "fuera de 24 h solo vale la plantilla aprobada");
  assert.match(wa.texto, /Hola Laura, te recuerdo tu visita a Piso reformado.*el miércoles 16 de diciembre a las 10:00/);
  const correo = t.correos.find((c) => c.para === "ana@x.com")!;
  assert.match(correo.texto, /Hola Ana, te recuerdo tu visita a Ático.*Te atenderá Marta Ruiz/);
  assert.doesNotMatch(correo.texto, /\*/, "sin negritas de WhatsApp en el email");

  // No se repite
  assert.deepEqual(await t.motor.recordatorios(t.demo.id), []);

  // Una visita agendada ya dentro de la ventana no lleva recordatorio (se acaba de confirmar)
  const otra = await t.repo.crearLead({ canal: "email", origen: "web", nombre: "Pepe", email: "pepe@x.com" });
  await t.repo.crearVisita({ leadId: otra.id, ref: "BM-103", comercialId: marta.id, inicio: horas(40), fin: horas(40.75) });
  assert.deepEqual(await t.motor.recordatorios(t.demo.id), []);
});
