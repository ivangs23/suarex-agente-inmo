import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { huecosLibres } from "../src/calendario.js";
import { comercialPara } from "../src/reparto.js";

async function equipo(t: Awaited<ReturnType<typeof montar>>) {
  const cs = await t.repo.comerciales();
  return { marta: cs.find((c) => c.nombre === "Marta Ruiz")!, javier: cs.find((c) => c.nombre === "Javier Soler")!, cs };
}

test("reparto: el cliente se queda con el primer comercial aunque pregunte por un piso de otro", async (tc) => {
  const guion: Parameters<typeof montar>[1] = [];
  const t = await montar(tc, guion);
  const { marta } = await equipo(t);
  // BM-101 es de Marta y BM-103 de Javier
  const huecos = huecosLibres(t.demo.config, marta.id, [], new Date("2026-12-14T09:00:00Z"));
  guion.push(
    [{ herramienta: { nombre: "guardar_datos_lead", entrada: { nombre: "Laura", inmueble_ref: "BM-101", operacion: "compra" } } }],
    [{ texto: "¡Hola Laura!" }],
    [{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-103", inicio: huecos[0].inicio } } }],
    [{ texto: "Hecho." }],
  );
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "611111111", nombre: "Laura", texto: "Hola, me interesa el de Ruzafa" });
  await t.motor.esperar();
  assert.equal((await t.repo.lead(leadId))!.comercialId, marta.id, "el primero que la atiende es la captadora del piso");

  await t.post(t.A + "/sim/whatsapp", { telefono: "611111111", texto: "Y quiero ver también el de Campanar" });
  await t.motor.esperar();
  const [visita] = await t.repo.visitas();
  assert.equal(visita.ref, "BM-103");
  assert.equal(visita.comercialId, marta.id, "la visita del piso de Javier la hace Marta, que es su comercial");
  assert.equal((await t.repo.lead(leadId))!.comercialId, marta.id);
});

test("reparto: modo piso, turnos y zona", async (tc) => {
  const t = await montar(tc);
  const { marta, javier, cs } = await equipo(t);
  const inm = await t.repo.inmuebles();
  const bm103 = inm.find((i) => i.ref === "BM-103")!; // de Javier
  const ctx = (agencia = t.demo) => ({ agencia, comerciales: cs, repo: t.repo, ahora: () => new Date("2026-12-14T09:00:00Z") });

  // Modo «primero» (por defecto) frente a modo «piso»
  assert.equal((await comercialPara(ctx(), { comercialId: marta.id, cualificacion: {} }, bm103)).id, marta.id);
  const modoPiso = { ...t.demo, config: { ...t.demo.config, asignacion: { cliente: "piso" as const, reparto: "turnos" as const } } };
  assert.equal((await comercialPara(ctx(modoPiso), { comercialId: marta.id, cualificacion: {} }, bm103)).id, javier.id);

  // Por turnos: sin piso, al que menos clientes lleva
  await t.repo.crearLead({ canal: "email", origen: "web", nombre: "A", comercialId: marta.id });
  await t.repo.crearLead({ canal: "email", origen: "web", nombre: "B", comercialId: marta.id });
  await t.repo.crearLead({ canal: "email", origen: "web", nombre: "C", comercialId: javier.id });
  t.mover(60_000);
  assert.equal((await comercialPara(ctx(), null)).id, javier.id);
  await t.repo.crearLead({ canal: "email", origen: "web", nombre: "D", comercialId: javier.id });
  t.mover(60_000);
  // Empate 2-2: al que hace más que no recibe uno (Marta)
  assert.equal((await comercialPara(ctx(), null)).id, marta.id);

  // Por zona: busca en Patacona -> Javier aunque le toque a Marta por turnos
  await t.repo.crearLead({ canal: "email", origen: "web", nombre: "E", comercialId: javier.id });
  const porZona = { ...t.demo, config: { ...t.demo.config, asignacion: { cliente: "primero" as const, reparto: "zona" as const } } };
  assert.equal((await comercialPara(ctx(porZona), { comercialId: null, cualificacion: { zona: "patacona o alboraya" } })).id, javier.id);
  assert.equal((await comercialPara(ctx(porZona), { comercialId: null, cualificacion: { zona: "Algún sitio raro" } })).id, marta.id, "sin zona conocida, por turnos");
  // Un comercial inactivo no recibe clientes
  const sinJavier = cs.map((c) => (c.id === javier.id ? { ...c, activo: false } : c));
  assert.equal((await comercialPara({ ...ctx(porZona), comerciales: sinJavier }, { comercialId: javier.id, cualificacion: { zona: "patacona" } })).id, marta.id);

  // La opción se guarda en la configuración y se valida
  const conf = (await t.pedir("GET", t.A + "/config")).json.config;
  assert.deepEqual(conf.asignacion, { cliente: "primero", reparto: "turnos" });
  conf.asignacion = { cliente: "primero", reparto: "sorteo" };
  assert.equal((await t.pedir("PUT", t.A + "/config", { nombre: "Inmobiliaria Brisa Mediterránea", config: conf })).status, 400);
  conf.asignacion = { cliente: "piso", reparto: "zona" };
  assert.equal((await t.pedir("PUT", t.A + "/config", { nombre: "Inmobiliaria Brisa Mediterránea", config: conf })).status, 200);
  assert.deepEqual((await t.pedir("GET", t.A + "/config")).json.config.asignacion, { cliente: "piso", reparto: "zona" });
});

test("operaciones e informe mensual por comercial", async (tc) => {
  const t = await montar(tc);
  const { marta, javier } = await equipo(t);
  const lead = await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", nombre: "Laura", comercialId: javier.id });
  await t.repo.crearLead({ canal: "email", origen: "web", nombre: "Pedro", comercialId: marta.id });
  await t.repo.crearVisita({ leadId: lead.id, ref: "BM-101", comercialId: javier.id, inicio: "2026-12-11T09:00:00.000Z", fin: "2026-12-11T09:45:00.000Z" });
  await t.repo.crearVisita({ leadId: lead.id, ref: "BM-102", comercialId: javier.id, inicio: "2026-12-18T09:00:00.000Z", fin: "2026-12-18T09:45:00.000Z" });

  // Por defecto: captador = comercial del piso (Marta), vendedor = comercial del cliente (Javier)
  const op = await t.post(t.A + "/operaciones", { ref: "bm-101", leadId: lead.id, precio: 280000, fecha: "2026-12-14" });
  assert.equal(op.captadorId, marta.id);
  assert.equal(op.vendedorId, javier.id);
  assert.equal(op.tipo, "venta");
  assert.equal((await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!.estado, "vendido");

  // Indicados a mano, y sin tocar el piso
  await t.post(t.A + "/operaciones", { ref: "BM-201", captadorId: javier.id, vendedorId: javier.id, precio: 1100, fecha: "2026-12-02", marcarInmueble: false });
  assert.equal((await t.repo.inmuebles()).find((i) => i.ref === "BM-201")!.estado, "disponible");
  // Otro mes no cuenta
  await t.post(t.A + "/operaciones", { ref: "BM-103", fecha: "2026-11-30" });
  assert.equal((await t.pedir("POST", t.A + "/operaciones", { ref: "NO-EXISTE", fecha: "2026-12-01" })).status, 400);
  assert.equal((await t.pedir("POST", t.A + "/operaciones", { ref: "BM-102", fecha: "14/12/2026" })).status, 400);

  const inf = (await t.pedir("GET", t.A + "/informe?mes=2026-12")).json;
  const fila = (id: string) => inf.filas.find((f: any) => f.comercialId === id);
  assert.deepEqual(
    { ...fila(javier.id), comercialId: undefined },
    { comercialId: undefined, nombre: "Javier Soler", activo: true, contactos: 1, visitas: 2, visitasHechas: 1, captadas: 1, importeCaptado: 1100, vendidas: 2, importeVendido: 281100 },
  );
  assert.equal(fila(marta.id).captadas, 1);
  assert.equal(fila(marta.id).importeCaptado, 280000);
  assert.equal(fila(marta.id).vendidas, 0);
  assert.equal(fila(marta.id).contactos, 1);
  assert.equal(inf.operaciones.length, 2);
  assert.equal(inf.operaciones.find((o: any) => o.ref === "BM-101").cliente, "Laura");
  assert.equal(inf.operaciones.find((o: any) => o.ref === "BM-101").captador, "Marta Ruiz");

  const csv = await t.pedir("GET", t.A + "/informe?mes=2026-12&formato=csv");
  assert.equal(csv.status, 200);
  assert.match(csv.texto, /Javier Soler;1;2;1;1;1100;2;281100/);
  assert.match(csv.texto, /2026-12-14;BM-101;venta;280000;Marta Ruiz;Javier Soler;Laura;/);

  // Sin mes: el actual. Noviembre tiene la otra operación.
  assert.equal((await t.pedir("GET", t.A + "/informe")).json.mes, "2026-12");
  assert.equal((await t.pedir("GET", t.A + "/informe?mes=2026-11")).json.operaciones.length, 1);

  // Borrar
  assert.equal((await t.pedir("DELETE", t.A + `/operaciones/${op.id}`, {})).status, 200);
  assert.equal((await t.pedir("DELETE", t.A + `/operaciones/${op.id}`, {})).status, 404);
  assert.equal((await t.pedir("GET", t.A + "/informe?mes=2026-12")).json.operaciones.length, 1);

  // Un comercial no ve el informe
  const cookieCom = await (async () => {
    await t.usuarios.crear({ email: "javier@brisa.es", nombre: "Javier", contrasena: "contrasena-larga-1", rol: "comercial", agenciaId: t.demo.id, comercialId: javier.id } as any);
    return t.entrar("javier@brisa.es");
  })();
  assert.equal((await t.pedir("GET", t.A + "/informe", undefined, cookieCom!)).status, 403);
});
