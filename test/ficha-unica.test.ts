import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { juntarFichas, normalizarNombre, posiblesDuplicados, type FichaParaCruce } from "../src/fichaUnica.js";

const ficha = (id: string, d: Partial<FichaParaCruce> = {}): FichaParaCruce => ({
  id, nombre: null, telefonoNorm: null, email: null, telegramChatId: null, messengerId: null, instagramId: null, inmuebleRef: null, canal: "whatsapp", creadoEn: "2026-12-14T09:00:00Z", ...d,
});

test("ficha única: nombres normalizados y posibles duplicados", () => {
  assert.deepEqual(normalizarNombre("José María_PÉREZ"), ["jose", "maria", "perez"]);
  const ds = posiblesDuplicados([
    ficha("1", { nombre: "Laura Gómez", telefonoNorm: "34612345678" }),
    ficha("2", { nombre: "laura gomez", canal: "instagram", instagramId: "ig1" }),
    // Mismo nombre pero otro teléfono: son personas distintas
    ficha("3", { nombre: "Laura Gómez", telefonoNorm: "34699999999" }),
    // Mismo piso, por otro canal, pocas horas después y sin nombre
    ficha("4", { nombre: "Pedro", inmuebleRef: "BR-001", creadoEn: "2026-12-14T09:00:00Z" }),
    ficha("5", { inmuebleRef: "BR-001", canal: "messenger", messengerId: "m1", creadoEn: "2026-12-14T12:00:00Z" }),
    // Mismo email (ficha antigua que no se unió sola)
    ficha("6", { email: "ana@x.es" }),
    ficha("7", { email: "ANA@x.es", canal: "email" }),
    // Mismo teléfono pero dos cuentas de Instagram distintas: no se proponen
    ficha("8", { telefonoNorm: "34600000000", instagramId: "a" }),
    ficha("9", { telefonoNorm: "34600000000", instagramId: "b" }),
  ]);
  const par = (a: string, b: string) => ds.find((d) => d.a === a && d.b === b);
  assert.ok(par("1", "2")?.motivos.includes("mismo nombre y apellidos"));
  assert.equal(par("1", "3"), undefined);
  assert.ok(par("2", "3"), "sin teléfono en una de las dos, el nombre basta para proponerlo");
  assert.match(par("4", "5")!.motivos[0], /mismo piso/);
  assert.equal(par("6", "7")?.fuerte, true);
  assert.equal(par("8", "9"), undefined);
  assert.equal(posiblesDuplicados([ficha("1", { nombre: "Laura Gómez" }), ficha("2", { nombre: "Laura Gómez" })], new Set(["1|2"])).length, 0, "las marcadas como distintas no salen");
});

test("ficha única: al juntar se rellena lo que falta y no se pierde un teléfono distinto", () => {
  const p = { nombre: "Laura", telefono: "612345678", telefono_norm: "34612345678", email: null, estado: "conversando", canal: "whatsapp", cualificacion: { operacion: "compra" }, busquedas: [], notas: null, creado_en: "2026-12-10T10:00:00Z", ultimo_mensaje_lead_en: "2026-12-10T10:00:00Z" };
  const b = { nombre: "Laura Gómez", telefono: "699111222", telefono_norm: "34699111222", email: "laura@x.es", instagram_id: "ig1", estado: "cualificado", canal: "instagram", cualificacion: { presupuesto: "300.000", operacion: "alquiler" }, busquedas: [], notas: null, creado_en: "2026-12-14T10:00:00Z", ultimo_mensaje_lead_en: "2026-12-14T10:00:00Z", seguimientos_enviados: 0 };
  const { cambios, antes } = juntarFichas(p, b);
  assert.equal(cambios.nombre, undefined, "el nombre que ya tenía se queda");
  assert.equal(cambios.email, "laura@x.es");
  assert.equal(cambios.instagram_id, "ig1");
  assert.equal(cambios.estado, "cualificado");
  assert.equal(cambios.canal, "instagram", "se contesta por el último canal por el que escribió");
  assert.deepEqual(cambios.cualificacion, { presupuesto: "300.000", operacion: "compra" });
  assert.match(String(cambios.notas), /Otro teléfono: 699111222/);
  assert.equal(antes.email, null);
});

test("ficha única: quien escribe por Instagram y da el teléfono de su WhatsApp queda en una sola ficha", async (t) => {
  const m = await montar(t, [
    [{ texto: "¡Hola Laura! El piso sigue disponible." }],
    [{ texto: "Hola, ¿me dejas tu teléfono?" }],
    [{ herramienta: { nombre: "guardar_datos_lead", entrada: { telefono: "612 345 678", email: "laura@correo.es" } } }],
    [{ texto: "¡Gracias! Lo tengo." }],
    [{ texto: "Perfecto, te cuento por aquí." }],
  ]);
  const { leadId: wa } = await m.post(m.A + "/sim/whatsapp", { telefono: "612345678", nombre: "Laura", texto: "Hola, ¿sigue el piso?" });
  await m.motor.esperar();
  m.mover(3_600_000);
  const { leadId: ig } = await m.post(m.A + "/sim/social", { canal: "instagram", id: "igsid-laura", nombre: "laura.gomez", texto: "Hola, vi vuestro anuncio" });
  await m.motor.esperar();
  assert.notEqual(wa, ig);
  await m.post(m.A + "/sim/social", { canal: "instagram", id: "igsid-laura", texto: "Mi teléfono es el 612 345 678 y mi correo laura@correo.es" });
  await m.motor.esperar();

  const leads = await m.repo.leads();
  assert.equal(leads.length, 1, "una sola ficha");
  const l = leads[0];
  assert.equal(l.id, wa, "se queda la ficha más antigua");
  assert.equal(l.instagramId, "igsid-laura");
  assert.equal(l.email, "laura@correo.es");
  assert.equal(l.canal, "instagram", "el asistente sigue contestando por donde escribió la última vez");
  assert.deepEqual([...new Set(l.mensajes.filter((x) => x.de === "lead").map((x) => x.canal))], ["whatsapp", "instagram"]);
  assert.ok(l.mensajes.some((x) => x.de === "sistema" && /Mismo cliente: se ha unido su ficha de Instagram \(mismo teléfono\)/.test(x.texto)));
  // El asistente conserva la conversación de Instagram y recibe un resumen de la de WhatsApp
  const historial = JSON.stringify(await m.repo.historial(wa));
  assert.match(historial, /vi vuestro anuncio/);
  assert.match(historial, /misma persona que ya era cliente y escribió por WhatsApp/);
  assert.match(historial, /¿sigue el piso\?/);

  // Un mensaje nuevo por Instagram entra en la misma ficha
  await m.post(m.A + "/sim/social", { canal: "instagram", id: "igsid-laura", texto: "¿Me lo cuentas por aquí?" });
  await m.motor.esperar();
  assert.equal((await m.repo.leads()).length, 1);

  // El panel ve los dos canales y se puede contestar por el que se elija
  const detalle = await m.pedir("GET", `${m.A}/leads/${wa}`);
  assert.deepEqual(detalle.json.canales, ["whatsapp", "instagram"]);
  assert.equal(detalle.json.uniones.length, 1);
  await m.post(`${m.A}/leads/${wa}/pasar-a-persona`, {});
  await m.post(`${m.A}/leads/${wa}/responder`, { texto: "Te escribo por email con el dossier", canal: "email" });
  await m.motor.esperar();
  assert.equal(m.correos.at(-1)?.para, "laura@correo.es");
  assert.equal((await m.repo.lead(wa))!.mensajes.at(-1)!.canal, "email");
  const sinCanal = await m.pedir("POST", `${m.A}/leads/${wa}/responder`, { texto: "Hola", canal: "telegram" });
  assert.equal(sinCanal.status, 400);
  // Quien tenía abierta la ficha absorbida salta a la que queda
  const vieja = await m.pedir("GET", `${m.A}/leads/${ig}`);
  assert.equal(vieja.status, 404);
  assert.equal(vieja.json.unidoA, wa);

  // Separar: vuelven a ser dos, cada una con lo suyo, y no se vuelven a unir solas
  const separado = await m.post(`${m.A}/uniones/${detalle.json.uniones[0].id}/separar`, {});
  assert.equal(separado.absorbidoId, ig);
  const a = (await m.repo.lead(wa))!;
  const b = (await m.repo.lead(ig))!;
  assert.equal(a.instagramId, null);
  assert.equal(a.email, null, "la principal recupera lo que tenía");
  assert.equal(b.instagramId, "igsid-laura");
  assert.ok(a.mensajes.filter((x) => x.de === "lead").every((x) => x.canal === "whatsapp"));
  assert.ok(b.mensajes.some((x) => x.texto === "¿Me lo cuentas por aquí?"), "lo que llegó después por Instagram vuelve con su ficha");
  assert.equal(await m.motor.unirCoincidentes(m.demo.id), 0);
  assert.equal((await m.repo.leads()).length, 2);
});

test("ficha única: las fichas que ya compartían teléfono se unen solas en la vuelta de cada minuto", async (t) => {
  const m = await montar(t);
  const viejo = await m.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", telefono: "+34 611 22 33 44", nombre: "Iván" });
  await m.repo.anadirMensaje(viejo.id, { de: "lead", canal: "whatsapp", texto: "Hola por WhatsApp" });
  m.mover(60_000);
  const nuevo = await m.repo.crearLead({ canal: "messenger", origen: "messenger", messengerId: "psid-ivan", nombre: "Iván González" });
  await m.repo.anadirMensaje(nuevo.id, { de: "lead", canal: "messenger", texto: "Hola por Messenger" });
  await m.repo.actualizarLead(nuevo.id, { telefono: "611223344" });
  await m.motor.seguimientosTodas();
  await m.motor.esperar();
  const leads = await m.repo.leads();
  assert.equal(leads.length, 1);
  assert.equal(leads[0].id, viejo.id);
  assert.equal(leads[0].messengerId, "psid-ivan");
  assert.equal(leads[0].nombre, "Iván");
  assert.deepEqual(leads[0].mensajes.filter((x) => x.de === "lead").map((x) => x.texto), ["Hola por WhatsApp", "Hola por Messenger"]);
});

test("ficha única: un posible duplicado se une a mano o se descarta", async (t) => {
  const m = await montar(t);
  const a = await m.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", telefono: "622000111", nombre: "Marta Casas" });
  m.mover(60_000);
  const b = await m.repo.crearLead({ canal: "instagram", origen: "instagram", instagramId: "ig-marta", nombre: "marta.casas" });
  const c = await m.repo.crearLead({ canal: "messenger", origen: "messenger", messengerId: "ms-marta", nombre: "Marta Casas" });
  const estado = await m.pedir("GET", `${m.A}/estado`);
  assert.equal(estado.json.leads.find((l: any) => l.id === a.id).nDuplicados, 2);
  const d = await m.pedir("GET", `${m.A}/leads/${a.id}`);
  assert.deepEqual(d.json.duplicados.map((x: any) => x.id).sort(), [b.id, c.id].sort());

  await m.post(`${m.A}/leads/${a.id}/distintos`, { con: c.id });
  const r = await m.post(`${m.A}/leads/${b.id}/unir`, { con: a.id });
  assert.equal(r.principalId, a.id);
  const queda = await m.pedir("GET", `${m.A}/leads/${a.id}`);
  assert.equal(queda.json.instagramId, "ig-marta");
  assert.equal(queda.json.duplicados.length, 0, "la descartada ya no se propone");
  assert.match(queda.json.mensajes.at(-1).texto, /unidas a mano, por Admin Brisa/);
  // Dos cuentas de Instagram distintas no caben en una ficha
  const otra = await m.repo.crearLead({ canal: "instagram", origen: "instagram", instagramId: "ig-otra", nombre: "Marta Casas" });
  const mal = await m.pedir("POST", `${m.A}/leads/${otra.id}/unir`, { con: a.id });
  assert.equal(mal.status, 400);
  assert.match(mal.json.error, /Instagram/);
});

test("ficha única: al poner en la ficha el teléfono de otro cliente, se unen", async (t) => {
  const m = await montar(t);
  const a = await m.repo.crearLead({ canal: "email", origen: "email", email: "pablo@x.es", nombre: "Pablo" });
  m.mover(60_000);
  const b = await m.repo.crearLead({ canal: "telegram", origen: "telegram", telegramChatId: "555", nombre: "Pablo R." });
  const r = await m.pedir("PATCH", `${m.A}/leads/${b.id}`, { email: "Pablo@x.es" });
  assert.equal(r.status, 200);
  assert.equal(r.json.unidoA, a.id);
  assert.equal(r.json.telegramChatId, "555");
  assert.equal((await m.repo.leads()).length, 1);
});
