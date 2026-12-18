import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { fueraDeHorario } from "../src/metricas.js";
import { crearAgenciaDemo } from "../src/semilla.js";
import { conectar, migrar } from "../src/db/index.js";

test("métricas: fuera de horario según el horario de visitas de la agencia", async () => {
  const db = await conectar("memoria");
  await migrar(db);
  const demo = await crearAgenciaDemo(db);
  const h = demo.config.horarioVisitas;
  assert.equal(fueraDeHorario(new Date("2026-12-14T09:00:00Z"), h), false, "lunes 10:00 en Madrid: dentro");
  assert.equal(fueraDeHorario(new Date("2026-12-14T22:00:00Z"), h), true, "lunes 23:00: fuera");
  assert.equal(fueraDeHorario(new Date("2026-12-20T10:00:00Z"), h), true, "domingo: fuera");
  await db.cerrar();
});

test("métricas: contactos del mes, fuera de horario, rapidez, canales y comparación", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Ana, ¿qué piso te interesa?" }], [{ texto: "Hola Luis, dime qué buscas." }]]);

  const vacio = (await t.pedir("GET", t.A + "/metricas?mes=2026-12")).json;
  assert.equal(vacio.contactos.total, 0);
  assert.equal(vacio.respuesta.medianaSegundos, null);

  // Lunes 10:00 (en horario) y lunes 23:00 (fuera)
  await t.post(t.A + "/sim/whatsapp", { telefono: "600000001", nombre: "Ana", texto: "Hola" });
  await t.motor.esperar();
  t.mover(13 * 3_600_000);
  await t.post(t.A + "/sim/whatsapp", { telefono: "600000002", nombre: "Luis", texto: "Buenas noches" });
  await t.motor.esperar();

  const m = (await t.pedir("GET", t.A + "/metricas?mes=2026-12")).json;
  assert.equal(m.mes, "2026-12");
  assert.equal(m.iaAutonoma, true);
  assert.equal(m.contactos.total, 2);
  assert.equal(m.contactos.fueraHorario, 1);
  assert.equal(m.contactos.fueraHorarioRapida, 1);
  assert.deepEqual(m.contactos.porCanal, { whatsapp: 2 });
  assert.equal(m.respuesta.medidas, 2);
  assert.equal(m.respuesta.rapidas, 2);
  assert.equal(m.respuesta.porAsistente, 2);
  assert.ok(m.respuesta.medianaSegundos !== null && m.respuesta.medianaSegundos < 300);
  assert.equal(m.mensajes.asistente, 2);
  assert.equal(m.mensajes.asistenteFueraHorario, 1);
  assert.equal(m.horasAhorradas, Math.round((2 * m.minutosPorRespuesta) / 6) / 10);
  assert.equal(m.anterior.mes, "2026-11");
  assert.equal(m.anterior.contactos, 0);
  assert.equal(m.evolucion.length, 6);
  assert.equal(m.evolucion.at(-1).mes, "2026-12");
  assert.equal(m.evolucion.at(-1).contactos, 2);
  assert.equal(m.evolucion[0].mes, "2026-07");

  // Una operación del mes cuenta con su importe
  const ref = (await t.repo.inmuebles())[0].ref;
  await t.post(t.A + "/operaciones", { ref, fecha: "2026-12-15", precio: 200000 });
  const m2 = (await t.pedir("GET", t.A + "/metricas?mes=2026-12")).json;
  assert.equal(m2.operaciones.total, 1);
  assert.equal(m2.operaciones.importe, 200000);

  // Mes en curso: el anterior se cuenta solo hasta el mismo día (aquí, del 1 al 15 de noviembre)
  assert.equal(m2.anterior.mismosDias, true);
  const ins = (fecha: string) =>
    t.db.query("insert into leads (id, agencia_id, canal, origen, creado_en) values (gen_random_uuid(), $1, 'whatsapp', 'whatsapp', $2)", [t.demo.id, fecha]);
  await ins("2026-11-03T10:00:00Z");
  await ins("2026-11-25T10:00:00Z");
  const m3 = (await t.pedir("GET", t.A + "/metricas?mes=2026-12")).json;
  assert.equal(m3.anterior.contactos, 1, "el del 25 de noviembre aún no toca");
  const novCompleto = (await t.pedir("GET", t.A + "/metricas?mes=2026-11")).json;
  assert.equal(novCompleto.contactos.total, 2);
  assert.equal(novCompleto.enCurso, false);

  // Otro mes no mezcla datos
  const oct = (await t.pedir("GET", t.A + "/metricas?mes=2026-10")).json;
  assert.equal(oct.contactos.total, 0);
  assert.equal(oct.operaciones.total, 0);
});

test("métricas: solo para administradores", async (tc) => {
  const t = await montar(tc);
  await t.usuarios.crear({ email: "comercial@brisa.es", nombre: "Comercial", contrasena: "contrasena-larga-1", rol: "comercial", agenciaId: t.demo.id });
  const cookie = (await t.entrar("comercial@brisa.es"))!;
  assert.equal((await t.pedir("GET", t.A + "/metricas", undefined, cookie)).status, 403);
  assert.equal((await t.pedir("GET", t.A + "/metricas")).status, 200);
});
