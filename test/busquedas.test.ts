import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { busquedaGuardada, encaja, queLeEncaja } from "../src/cruce.js";
import { convertirInmopc, zonasDeDemanda } from "../src/importarInmopc.js";
import type { Inmueble, Lead } from "../src/tipos.js";

const piso = (x: Partial<Inmueble>): Inmueble => ({
  ref: "X-1", titulo: "Piso de 3 dormitorios en venta", operacion: "venta", precio: 120000, barrio: "Centro - Colegio", direccion: "", m2: 90, habitaciones: 3, banos: 1, planta: "", extras: [], estado: "disponible", comercial: "c", ...x,
});

test("búsquedas guardadas: tipo, precio, dormitorios y zonas parecidas", () => {
  const b = busquedaGuardada({ id: "1", operacion: "venta", tipo: "Piso", precioMax: 130000, habitacionesMin: 3, zonas: ["Centro"], creada: "" });
  const r = encaja(b, piso({}))!;
  assert.ok(r, "Centro encaja con «Centro - Colegio»");
  assert.match(r.razones.join(" | "), /presupuesto.*Es piso.*zona que busca \(Centro\).*pide 3 o más/);
  assert.equal(encaja(b, piso({ titulo: "Casa de 3 dormitorios en venta" })), null, "otro tipo");
  assert.equal(encaja(b, piso({ barrio: "San Marcos" })), null, "otra zona");
  assert.equal(encaja(b, piso({ habitaciones: 2 })), null, "pocos dormitorios");
  assert.equal(encaja(b, piso({ precio: 150000 })), null, "caro");
  const atico = busquedaGuardada({ id: "2", operacion: "venta", tipo: "Atico", precioMax: 200000, zonas: [], creada: "" });
  assert.ok(encaja(atico, piso({ titulo: "Ático en venta en Centro" })), "sin tildes");
});

test("búsquedas guardadas: un contacto con varias demandas recibe lo que encaja con cualquiera", () => {
  const cartera = [piso({ ref: "P" }), piso({ ref: "C", titulo: "Casa en venta", precio: 90000, barrio: "San Marcos", habitaciones: 4 }), piso({ ref: "L", titulo: "Local comercial en alquiler", operacion: "alquiler", precio: 500, habitaciones: 0 })];
  const lead = {
    estado: "cualificado",
    cualificacion: {},
    busquedas: [
      { id: "1", operacion: "venta", tipo: "Piso", precioMax: 130000, zonas: ["Centro"], creada: "" },
      { id: "2", operacion: "venta", tipo: "Casa", precioMax: 100000, habitacionesMin: 3, zonas: [], creada: "" },
    ],
  } as unknown as Lead;
  assert.deepEqual(queLeEncaja(lead, cartera).map((x) => x.inmueble.ref).sort(), ["C", "P"]);
});

test("InmoPC: cada demanda de un contacto queda como búsqueda guardada", () => {
  assert.deepEqual(zonasDeDemanda({ Zona: "Almendralejo (Centro - Colegio Ortega, Centro, Sa..." }), { zonas: ["Centro - Colegio Ortega", "Centro"], cortada: true });
  assert.deepEqual(zonasDeDemanda({ Zona: "Almendralejo (Almendralejo)" }), { zonas: [], cortada: false });
  assert.deepEqual(zonasDeDemanda({ Zona: "Almendralejo (Polideportivo )" }), { zonas: ["Polideportivo"], cortada: false });
  const r = convertirInmopc(
    {
      demandas: [
        { "Cod.": "10", Cliente: "Lucía", Movil: "600111222", "Oper.": "Venta", "Valor Máx.": "120.000 €", "Tipo Inmueble": "Piso", "Dorm.": "3", Zona: "Almendralejo (Centro)", "Fec. Alta": "01/02/2024" },
        { "Cod.": "11", Cliente: "Lucía", Movil: "600111222", "Oper.": "Alquiler", "Valor Máx.": "500 €", "Tipo Inmueble": "Local Com." },
      ],
    },
    [],
  );
  assert.equal(r.contactos.length, 1);
  const [c] = r.contactos;
  assert.deepEqual(
    c.busquedas.map(({ id, operacion, tipo, precioMax, habitacionesMin, zonas }) => ({ id, operacion, tipo, precioMax, habitacionesMin, zonas })),
    [
      { id: "inmopc-11", operacion: "alquiler", tipo: "Local", precioMax: 500, habitacionesMin: undefined, zonas: [] },
      { id: "inmopc-10", operacion: "venta", tipo: "Piso", precioMax: 120000, habitacionesMin: 3, zonas: ["Centro"] },
    ],
  );
  assert.equal(c.busquedas[1].creada, "2024-02-01T00:00:00.000Z");
  assert.match(c.notas, /código 11[\s\S]*código 10/);
});

test("API: guardar y quitar búsquedas de un contacto", async (tc) => {
  const t = await montar(tc);
  const lead = await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", nombre: "Ana", telefono: "600111222" });
  const ruta = `${t.A}/leads/${lead.id}/busquedas`;
  const r = await t.pedir("PUT", ruta, { busquedas: [{ operacion: "venta", tipo: "Piso", precioMax: 300000, habitacionesMin: 3, zonas: ["Ruzafa"] }] });
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.busquedas.length, 1);
  const [b] = r.json.busquedas;
  assert.ok(b.id && b.creada);
  assert.deepEqual((await t.repo.lead(lead.id))!.busquedas!.map((x) => x.zonas), [["Ruzafa"]]);

  const encajan = (await t.pedir("GET", `${t.A}/leads/${lead.id}/encajan`)).json;
  assert.ok(Array.isArray(encajan));

  assert.equal((await t.pedir("PUT", ruta, { busquedas: [{ operacion: "trueque" }] })).status, 400);
  assert.equal((await t.pedir("PUT", `${t.A}/leads/00000000-0000-4000-8000-000000000000/busquedas`, { busquedas: [] })).status, 404);
  const vacia = await t.pedir("PUT", ruta, { busquedas: [] });
  assert.deepEqual(vacia.json.busquedas, []);
  assert.equal((await t.repo.lead(lead.id))!.busquedas, undefined);
});
