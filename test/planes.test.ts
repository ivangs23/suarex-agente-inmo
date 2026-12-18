import { test } from "node:test";
import assert from "node:assert/strict";
import { montar, CLAVE } from "./montaje.js";
import { FUNCIONES, PLANES, planMinimo, tiene, esBajada, resumenPlan, type Funcion } from "../src/planes.js";
import { conectar, migrar } from "../src/db/index.js";
import { Agencias } from "../src/agencias.js";

test("planes: matriz completa de tiene() para los tres planes", () => {
  const esperado: Record<Funcion, [boolean, boolean, boolean]> = {
    ia_autonoma: [false, true, true],
    cualificacion: [false, true, true],
    agenda_ia: [false, true, true],
    seguimiento_auto: [false, true, true],
    oportunidades: [false, false, true],
    captacion: [false, false, true],
    acciones_bloque: [false, false, true],
    webhook: [false, false, true],
  };
  assert.deepEqual(Object.keys(esperado).sort(), [...FUNCIONES].sort());
  for (const f of FUNCIONES) {
    assert.deepEqual(
      [tiene({ plan: "esencial" }, f), tiene({ plan: "asistente" }, f), tiene({ plan: "agencia" }, f)],
      esperado[f],
      f,
    );
  }
  assert.equal(planMinimo("ia_autonoma"), "asistente");
  assert.equal(planMinimo("webhook"), "agencia");
  assert.deepEqual([PLANES.esencial.maxUsuarios, PLANES.asistente.maxUsuarios, PLANES.agencia.maxUsuarios], [3, 5, 10]);
  // Un valor desconocido no quita funciones a nadie
  assert.equal(tiene({ plan: "raro" }, "webhook"), true);
  assert.equal(esBajada("agencia", "esencial"), true);
  assert.equal(esBajada("esencial", "asistente"), false);
  const r = resumenPlan({ plan: "asistente", plazo: "anual" }, 4);
  assert.equal(r.nombre, "Asistente");
  assert.equal(r.plazoNombre, "Anual");
  assert.equal(r.maxUsuarios, 5);
  assert.equal(r.funciones.oportunidades.incluida, false);
  assert.equal(r.funciones.oportunidades.planNecesarioNombre, "Agencia");
});

test("planes: las agencias que ya existían quedan en Agencia al migrar", async () => {
  const db = await conectar("memoria");
  await migrar(db);
  // Simula una base de antes de los planes
  await db.exec("alter table agencias drop column plan; alter table agencias drop column plazo; alter table agencias drop column plan_desde; alter table agencias drop column plan_hasta;");
  await db.query("insert into agencias (id, slug, nombre, config, email_token) values (gen_random_uuid(), 'vieja', 'Vieja', '{}'::jsonb, 'tok-vieja')");
  await migrar(db);
  const [a] = await new Agencias(db).listar();
  assert.equal(a.plan, "agencia");
  assert.equal(a.plazo, "mensual");
  assert.equal(a.planHasta, null);
  assert.ok(a.planDesde);
  // La restricción no deja guardar un plan que no existe
  await assert.rejects(db.query("update agencias set plan = 'oro'"));
  await db.cerrar();
});

test("planes: SuarEx elige y cambia el plan desde /admin y la agencia lo ve en «Tu plan»", async (tc) => {
  const t = await montar(tc);
  const yo = (await t.entrar("yo@suarex.es"))!;

  // La demo y lo que ya existía, en Agencia
  let lista = (await t.pedir("GET", "/api/admin/agencias", undefined, yo)).json;
  assert.equal(lista.find((a: any) => a.id === t.demo.id).plan, "agencia");
  assert.equal(lista.find((a: any) => a.id === t.demo.id).usuarios, 1);

  // Alta con plan y plazo
  const b = await t.post("/api/admin/agencias", { nombre: "Fincas Sur", plan: "esencial", plazo: "anual", admin: { email: "admin@sur.es", nombre: "Sara", contrasena: CLAVE } }, yo);
  assert.equal(b.plan, "esencial");
  assert.equal(b.plazo, "anual");
  assert.equal((await t.pedir("POST", "/api/admin/agencias", { nombre: "X", plan: "oro", admin: { email: "x@x.es", contrasena: CLAVE } }, yo)).status, 400);

  // La agencia ve su plan, sus usuarios y lo que no incluye
  const cookieB = (await t.entrar("admin@sur.es"))!;
  let cfg = (await t.pedir("GET", `/api/agencias/${b.id}/config`, undefined, cookieB)).json;
  assert.equal(cfg.plan.nombre, "Esencial");
  assert.equal(cfg.plan.plazoNombre, "Anual");
  assert.equal(cfg.plan.usuarios, 1);
  assert.equal(cfg.plan.maxUsuarios, 3);
  assert.equal(cfg.plan.funciones.ia_autonoma.incluida, false);
  assert.equal(cfg.plan.funciones.ia_autonoma.planNecesarioNombre, "Asistente");

  // La agencia no puede cambiar su plan
  assert.equal((await t.pedir("PUT", `/api/admin/agencias/${b.id}`, { plan: "agencia" }, cookieB)).status, 403);
  const tras = (await t.pedir("PUT", `/api/agencias/${b.id}/config`, { nombre: "Fincas Sur", config: cfg.config, plan: "agencia" }, cookieB));
  assert.ok(tras.status < 500);
  assert.equal((await t.agencias.porId(b.id))!.plan, "esencial");

  // SuarEx sube de plan: inmediato y renueva «desde»
  const antes = (await t.agencias.porId(b.id))!.planDesde;
  t.mover(60 * 60 * 1000);
  const subida = (await t.pedir("PUT", `/api/admin/agencias/${b.id}`, { plan: "asistente" }, yo)).json;
  assert.equal(subida.plan, "asistente");
  assert.equal(subida.plazo, "anual", "el plazo no cambia si no se toca");
  assert.notEqual(subida.planDesde, antes);
  cfg = (await t.pedir("GET", `/api/agencias/${b.id}/config`, undefined, cookieB)).json;
  assert.equal(cfg.plan.funciones.ia_autonoma.incluida, true);

  // Cambiar solo el plazo o la fecha de pago no renueva «desde»
  const plazo = (await t.pedir("PUT", `/api/admin/agencias/${b.id}`, { plazo: "bianual", planHasta: "2027-12-31" }, yo)).json;
  assert.equal(plazo.plazo, "bianual");
  assert.equal(plazo.planHasta, "2027-12-31");
  assert.equal(plazo.planDesde, subida.planDesde);
  assert.equal((await t.pedir("PUT", `/api/admin/agencias/${b.id}`, { planHasta: "" }, yo)).json.planHasta, null);
  assert.equal((await t.pedir("PUT", `/api/admin/agencias/${b.id}`, { plazo: "semanal" }, yo)).status, 400);
  assert.equal((await t.pedir("PUT", `/api/admin/agencias/00000000-0000-0000-0000-000000000000`, { plan: "esencial" }, yo)).status, 404);

  // Activar o desactivar sigue igual y no toca el plan
  const inactiva = (await t.pedir("PUT", `/api/admin/agencias/${b.id}`, { activa: false }, yo)).json;
  assert.equal(inactiva.activa, false);
  assert.equal(inactiva.plan, "asistente");

  lista = (await t.pedir("GET", "/api/admin/agencias", undefined, yo)).json;
  assert.equal(lista.find((a: any) => a.id === b.id).plan, "asistente");
});
