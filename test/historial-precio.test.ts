import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { filasAInmuebles } from "../src/importar.js";
import { convertirInmopc } from "../src/importarInmopc.js";

test("historial de precio: se guarda al cambiar y el asistente lo cuenta", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "ver_inmueble", entrada: { ref: "BM-101" } } }],
    [{ texto: "Sí, ha bajado de precio." }],
  ]);
  const inm = (await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!;
  const { fotos: _f, ref: _r, historialPrecios: _h, ...ficha } = inm;

  // Guardar sin cambiar el precio no añade nada; el historial no se puede mandar desde fuera
  await t.pedir("PUT", `${t.A}/inmuebles/BM-101`, { ...ficha, historialPrecios: [{ precio: 1, fecha: "2000-01-01" }] });
  const sinCambio = (await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!;
  assert.equal(sinCambio.historialPrecios!.length, 1);
  assert.equal(sinCambio.historialPrecios![0].precio, inm.precio);

  t.mover(24 * 3600_000);
  assert.equal((await t.pedir("PUT", `${t.A}/inmuebles/BM-101`, { ...ficha, precio: 250000 })).status, 200);
  const h = (await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!.historialPrecios!;
  assert.deepEqual(h.map((x) => x.precio), [inm.precio, 250000]);

  await t.post(t.A + "/sim/whatsapp", { telefono: "611222333", texto: "¿Ha bajado el piso de Ruzafa?" });
  await t.motor.esperar();
  const resultado = JSON.stringify(t.modelo.peticiones[1].messages.at(-1));
  assert.match(resultado, /Ha bajado de .* a 250\.000 €/);
  assert.doesNotMatch(resultado, /historialPrecios/);
});

test("estado retirado: se puede poner, se importa y el asistente no lo ofrece", async (tc) => {
  const t = await montar(tc);
  const inm = (await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!;
  const { fotos: _f, ref: _r, historialPrecios: _h, ...ficha } = inm;
  assert.equal((await t.pedir("PUT", `${t.A}/inmuebles/BM-101`, { ...ficha, estado: "retirado" })).status, 200);
  assert.equal((await t.pedir("PUT", `${t.A}/inmuebles/BM-101`, { ...ficha, estado: "borrado" })).status, 400);

  const c = [{ id: "c1", nombre: "Ana", email: "", telefono: "", zonas: [], activo: true }];
  assert.equal(filasAInmuebles("ref;precio;estado\nA;100;Baja", c).inmuebles[0].estado, "retirado");
  assert.equal(convertirInmopc({ inmuebles: [{ ref: "1", precio: "100 €", estado: "Fuera de la Venta" }] }, c).inmuebles[0].estado, "retirado");
});
