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
