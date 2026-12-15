import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";

test("ficha del inmueble: se guarda, se conserva si no se manda y el asistente la ve", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "ver_inmueble", entrada: { ref: "BM-101" } } }],
    [{ texto: "Sí, tiene calefacción de gas y hay un colegio al lado." }],
  ]);
  const inm = (await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!;
  const { fotos: _f, ref: _r, historialPrecios: _h, ficha: _fi, ...datos } = inm;
  const ruta = `${t.A}/inmuebles/BM-101`;
  const leer = async () => (await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!.ficha;

  const ficha = { conservacion: "Buen estado", antiguedad: "1998", orientacion: "", m2Construidos: 0, calidades: { Calefacción: "Gas natural con radiadores" }, cerca: ["Colegio Ortega"] };
  const r = await t.pedir("PUT", ruta, { ...datos, ficha });
  assert.equal(r.status, 200, r.texto);
  assert.deepEqual(await leer(), { conservacion: "Buen estado", antiguedad: "1998", calidades: { Calefacción: "Gas natural con radiadores" }, cerca: ["Colegio Ortega"] }, "lo vacío no se guarda");

  // Sin ficha (como en un CSV) se conserva; con una vacía se borra
  assert.equal((await t.pedir("PUT", ruta, { ...datos, precio: inm.precio })).status, 200);
  assert.equal((await leer())?.antiguedad, "1998");
  assert.equal((await t.pedir("PUT", ruta, { ...datos, ficha: { inventado: "x" } })).status, 400);

  await t.post(t.A + "/sim/whatsapp", { telefono: "611222333", texto: "¿El piso de Ruzafa tiene calefacción?" });
  await t.motor.esperar();
  const resultado = JSON.stringify(t.modelo.peticiones[1].messages.at(-1));
  assert.match(resultado, /Gas natural con radiadores/);
  assert.match(resultado, /Colegio Ortega/);

  assert.equal((await t.pedir("PUT", ruta, { ...datos, ficha: {} })).status, 200);
  assert.equal(await leer(), undefined);
});

test("parte privada del inmueble: se guarda para el equipo y el asistente no la ve", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "ver_inmueble", entrada: { ref: "BM-101" } } }],
    [{ texto: "Te cuento." }],
  ]);
  const inm = (await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!;
  const { fotos: _f, ref: _r, historialPrecios: _h, ...datos } = inm;
  const ruta = `${t.A}/inmuebles/BM-101`;
  const privado = { propietario: "Rosa Propietaria", telefono: "699000111", captacion: "Boca a boca", llaves: "En la oficina", notas: "" };
  assert.equal((await t.pedir("PUT", ruta, { ...datos, privado })).status, 200);
  const leer = async () => (await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!.privado;
  assert.deepEqual(await leer(), { propietario: "Rosa Propietaria", telefono: "699000111", captacion: "Boca a boca", llaves: "En la oficina" });
  assert.equal((await t.pedir("PUT", ruta, { ...datos, precio: inm.precio })).status, 200);
  assert.equal((await leer())?.propietario, "Rosa Propietaria", "sin mandarla, se conserva");
  assert.equal((await t.pedir("PUT", ruta, { ...datos, privado: { dni: "x" } })).status, 400);

  await t.post(t.A + "/sim/whatsapp", { telefono: "611222333", texto: "¿De quién es el piso de Ruzafa?" });
  await t.motor.esperar();
  const todo = JSON.stringify(t.modelo.peticiones);
  assert.doesNotMatch(todo, /Rosa Propietaria|699000111|Boca a boca|En la oficina/);

  assert.equal((await t.pedir("PUT", ruta, { ...datos, privado: {} })).status, 200);
  assert.equal(await leer(), undefined);
});
