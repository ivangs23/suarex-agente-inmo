import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";

test("resumen diario: sale una vez al día a la hora configurada, con lo nuevo y lo pendiente", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Ana, ¿qué piso te interesa?" }]]);
  await t.post(t.A + "/sim/whatsapp", { telefono: "600000001", nombre: "Ana", texto: "Hola" });
  await t.motor.esperar();

  // Las agencias demo no lo reciben
  await t.motor.seguimientosTodas();
  assert.equal(t.correos.filter((c) => c.asunto.startsWith("Resumen del día")).length, 0);

  await t.agencias.actualizar(t.demo.id, { modoDemo: false });
  await t.motor.seguimientosTodas(); // lunes 10:00, por defecto a las 8
  const resumenes = () => t.correos.filter((c) => c.asunto.startsWith("Resumen del día"));
  assert.equal(resumenes().length, 1);
  const r = resumenes()[0];
  assert.equal(r.para, "admin@brisa.es", "sin emails configurados va a los administradores");
  assert.match(r.asunto, /1 nuevo/);
  assert.match(r.texto, /CONTACTOS NUEVOS \(últimas 24 h\): 1/);
  assert.match(r.texto, /- Ana \(WhatsApp\)/);
  assert.match(r.texto, /VISITAS DE HOY: 0/);
  assert.match(r.texto, /PISOS DISPONIBLES SIN NINGÚN CONTACTO/);
  assert.match(r.texto, /\/app\?agencia=/);

  // No se repite el mismo día
  await t.motor.seguimientosTodas();
  assert.equal(resumenes().length, 1);

  // Al día siguiente, antes de la hora no; después sí
  t.mover(20 * 3_600_000); // martes 06:00
  await t.motor.seguimientosTodas();
  assert.equal(resumenes().length, 1);
  t.mover(5 * 3_600_000); // martes 11:00: Ana ya tiene más de 24 h
  await t.motor.seguimientosTodas();
  assert.equal(resumenes().length, 2);
  assert.match(resumenes()[1].texto, /CONTACTOS NUEVOS \(últimas 24 h\): 0/);

  // Destinatarios propios, validados, y desactivable
  const conf = (await t.pedir("GET", t.A + "/config")).json.config;
  conf.resumen = { activo: true, hora: 8, para: "no-es-un-email" };
  assert.equal((await t.pedir("PUT", t.A + "/config", { nombre: "Inmobiliaria Brisa Mediterránea", config: conf })).status, 400);
  conf.resumen = { activo: false, hora: 8, para: "jefa@brisa.es, otro@brisa.es" };
  assert.equal((await t.pedir("PUT", t.A + "/config", { nombre: "Inmobiliaria Brisa Mediterránea", config: conf })).status, 200);
  t.mover(24 * 3_600_000);
  await t.motor.seguimientosTodas();
  assert.equal(resumenes().length, 2, "desactivado no se envía");

  // «Enviarme uno ahora» desde Configuración
  const ahora = await t.post(t.A + "/resumen", {});
  assert.deepEqual(ahora.para, ["jefa@brisa.es", "otro@brisa.es"]);
  assert.equal(resumenes().at(-1)!.para, "jefa@brisa.es, otro@brisa.es");
});
