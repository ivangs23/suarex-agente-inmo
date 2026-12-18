import { test } from "node:test";
import assert from "node:assert/strict";
import { montar, CLAVE } from "./montaje.js";

test("pestaña Clientes: lista todos, ficha desglosada y borrado de uno o varios", async (tc) => {
  const t = await montar(tc);
  const [c1] = await t.repo.comerciales();
  const ana = await t.repo.crearLead({ canal: "whatsapp", origen: "idealista", nombre: "Ana", telefono: "600111222", comercialId: c1.id, inmuebleRef: "BM-101" });
  const luis = await t.repo.crearLead({ canal: "email", origen: "a mano", nombre: "Luis", email: "luis@x.es" });
  const eva = await t.repo.crearLead({ canal: "email", origen: "a mano", nombre: "Eva", email: "eva@x.es" });
  await t.repo.anadirMensaje(ana.id, { de: "lead", canal: "whatsapp", texto: "Hola, ¿sigue libre?" });
  await t.repo.anadirMensaje(ana.id, { de: "agente", canal: "whatsapp", texto: "Sí, ¿compra o alquiler?" });
  await t.repo.anadirMensaje(ana.id, { de: "sistema", canal: "whatsapp", texto: "Asignado" });
  await t.repo.crearNota(ana.id, { autorId: null, autor: "Admin Brisa", texto: "Llamar por la tarde" });
  await t.repo.guardarArchivo(ana.id, { tipo: "application/pdf", nombre: "nomina.pdf", datos: Buffer.from("%PDF") });
  await t.repo.crearVisita({ leadId: ana.id, ref: "BM-101", comercialId: c1.id, inicio: "2030-01-07T10:00:00Z", fin: "2030-01-07T10:30:00Z" });
  await t.repo.actualizarLead(ana.id, { cualificacion: { operacion: "compra", presupuesto: "250.000 €" } });

  // Lista: todos, con lo que tiene cada uno (los mensajes del sistema no cuentan)
  const lista = await t.pedir("GET", `${t.A}/clientes`);
  assert.equal(lista.status, 200, lista.texto);
  assert.equal(lista.json.length, 3);
  const fa = lista.json.find((c: any) => c.id === ana.id);
  assert.deepEqual(fa.cuenta, { mensajes: 2, visitas: 1, notas: 1, archivos: 1, operaciones: 0 });
  assert.equal(fa.mensajes, undefined, "la lista no lleva la conversación");
  assert.ok(fa.ultimaActividad);

  // Ficha desglosada
  const ficha = await t.pedir("GET", `${t.A}/clientes/${ana.id}`);
  assert.equal(ficha.status, 200, ficha.texto);
  assert.equal(ficha.json.nombre, "Ana");
  assert.equal(ficha.json.conversacion.lead, 1);
  assert.equal(ficha.json.conversacion.agente, 1);
  assert.equal(ficha.json.conversacion.ultimo.texto, "Sí, ¿compra o alquiler?");
  assert.equal(ficha.json.visitas.length, 1);
  assert.equal(ficha.json.notasEquipo[0].texto, "Llamar por la tarde");
  assert.equal(ficha.json.archivos[0].nombre, "nomina.pdf");
  assert.equal(ficha.json.cualificacion.presupuesto, "250.000 €");
  assert.ok(ficha.json.crm.siguientePaso);
  assert.equal((await t.pedir("GET", `${t.A}/clientes/00000000-0000-4000-8000-000000000000`)).status, 404);

  // Una comercial ve la pestaña pero no puede borrar
  await t.usuarios.crear({ email: "marta@brisa.es", nombre: "Marta", contrasena: CLAVE, rol: "comercial", agenciaId: t.demo.id, comercialId: c1.id });
  const marta = (await t.entrar("marta@brisa.es"))!;
  assert.equal((await t.pedir("GET", `${t.A}/clientes`, undefined, marta)).status, 200);
  assert.equal((await t.pedir("POST", `${t.A}/clientes/borrar`, { ids: [luis.id] }, marta)).status, 403);

  // Validación
  assert.equal((await t.pedir("POST", `${t.A}/clientes/borrar`, { ids: [] })).status, 400);
  assert.equal((await t.pedir("POST", `${t.A}/clientes/borrar`, { ids: ["no-es-un-id"] })).status, 400);

  // Borrar varios: se van con su conversación, visitas, notas y documentos
  const r = await t.pedir("POST", `${t.A}/clientes/borrar`, { ids: [ana.id, luis.id] });
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.borrados, 2);
  const quedan = (await t.pedir("GET", `${t.A}/clientes`)).json;
  assert.deepEqual(quedan.map((c: any) => c.id), [eva.id]);
  assert.equal(await t.repo.lead(ana.id), undefined);
  assert.equal((await t.repo.archivosDe(ana.id)).length, 0);
  assert.equal((await t.repo.notas(ana.id)).length, 0);
  assert.equal((await t.pedir("GET", `${t.A}/clientes/${ana.id}`)).status, 404);
});

test("pestaña Clientes: el contacto del chat de prueba no sale ni se borra", async (tc) => {
  const t = await montar(tc);
  const prueba = await t.repo.crearLead({ canal: "whatsapp", origen: "prueba:x", nombre: "Prueba", telefono: "600000000" });
  await t.db.query("update leads set prueba = true where id = $1", [prueba.id]);
  assert.equal((await t.pedir("GET", `${t.A}/clientes`)).json.length, 0);
  assert.equal((await t.pedir("GET", `${t.A}/clientes/${prueba.id}`)).status, 404);
  assert.equal((await t.pedir("POST", `${t.A}/clientes/borrar`, { ids: [prueba.id] })).json.borrados, 0);
});
