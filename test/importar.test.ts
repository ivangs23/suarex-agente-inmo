import test from "node:test";
import assert from "node:assert/strict";
import { leerCsv, numeroEs, filasAInmuebles, inmueblesACsv } from "../src/importar.js";
import { montar } from "./montaje.js";

const comerciales = [
  { id: "c1", nombre: "Marta Ruiz", email: "marta@example.com", telefono: "", zonas: [], activo: true },
  { id: "c2", nombre: "Javier Soler", email: "javier@example.com", telefono: "", zonas: [], activo: true },
];

test("lee CSV de Excel en español: punto y coma, comillas, BOM y saltos de línea", () => {
  const filas = leerCsv('﻿Ref;Título;Extras\r\nA-1;"Piso ""bonito""; con terraza";"garaje, trastero"\r\n\r\nA-2;Otro;\r\n');
  assert.deepEqual(filas, [["Ref", "Título", "Extras"], ["A-1", 'Piso "bonito"; con terraza', "garaje, trastero"], ["A-2", "Otro", ""]]);
  assert.deepEqual(leerCsv("a,b\n1,2"), [["a", "b"], ["1", "2"]]);
});

test("entiende precios y números en formato español", () => {
  assert.equal(numeroEs("289.000 €"), 289000);
  assert.equal(numeroEs("1.150,50"), 1150.5);
  assert.equal(numeroEs("92 m²"), 92);
  assert.equal(numeroEs("2,5"), 2.5);
  assert.equal(numeroEs("1.250.000"), 1250000);
  assert.equal(numeroEs(""), undefined);
});

test("convierte filas en inmuebles, con cabeceras flexibles y errores por fila", () => {
  const csv = [
    "Referencia;Título;Tipo;Precio;Zona;Metros;Dormitorios;Baños;Características;Estado;Agente;Foto",
    "BM-1;Piso en Ruzafa;Venta;289.000 €;Ruzafa;92;3;2;balcón, ascensor;Disponible;Marta;x.jpg",
    "BM-2;Estudio;Alquiler;850;Centro;40;1;1;;Reservado;javier@example.com;",
    "BM-3;Sin precio;Venta;;Centro;;;;;;;",
    "BM-1;Repetido;Venta;100000;;;;;;;;",
    "BM-4;Comercial raro;Venta;100000;;;;;;;Pepe;",
  ].join("\n");
  const r = filasAInmuebles(csv, comerciales);
  assert.deepEqual(r.columnasIgnoradas, ["Foto"]);
  assert.equal(r.inmuebles.length, 2);
  assert.deepEqual(
    { ...r.inmuebles[0] },
    { ref: "BM-1", titulo: "Piso en Ruzafa", operacion: "venta", precio: 289000, barrio: "Ruzafa", direccion: "", m2: 92, habitaciones: 3, banos: 2, planta: "", extras: ["balcón", "ascensor"], estado: "disponible", comercial: "c1" },
  );
  assert.equal(r.inmuebles[1].operacion, "alquiler");
  assert.equal(r.inmuebles[1].estado, "reservado");
  assert.equal(r.inmuebles[1].comercial, "c2");
  assert.deepEqual(r.errores.map((e) => [e.fila, e.ref]), [[4, "BM-3"], [5, "BM-1"], [6, "BM-4"]]);
  assert.match(r.errores[2].error, /Pepe/);

  assert.match(filasAInmuebles("titulo;zona\nx;y", comerciales).errores[0].error, /ref.*precio/);
});

test("lo que se exporta se vuelve a importar igual", () => {
  const { inmuebles } = filasAInmuebles("ref;precio;titulo;extras;comercial\nA;100;Uno; con ; punto y coma;a, b;Javier Soler", comerciales);
  const vuelta = filasAInmuebles(inmueblesACsv(inmuebles as any, comerciales), comerciales);
  assert.deepEqual(vuelta.inmuebles, inmuebles);
});

test("API: vista previa sin guardar, importación y exportación por agencia", async (tc) => {
  const t = await montar(tc);
  const csv = "ref;titulo;precio;comercial\nBM-101;Piso cambiado;300.000;Marta\nNUEVO-1;Bajo con patio;150000;";
  const previa = await t.post(`${t.A}/inmuebles/importar`, { csv, aplicar: false });
  assert.deepEqual([previa.validos, previa.nuevos, previa.actualizados, previa.aplicado], [2, 1, 1, false]);
  assert.equal((await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!.precio, 289000);

  await t.post(`${t.A}/inmuebles/importar`, { csv, aplicar: true });
  const lista = await t.repo.inmuebles();
  assert.equal(lista.find((i) => i.ref === "BM-101")!.precio, 300000);
  assert.ok(lista.some((i) => i.ref === "NUEVO-1"));

  const r = await fetch(t.base + `${t.A}/inmuebles/exportar.csv`, { headers: { Cookie: (await t.entrar("admin@brisa.es"))! } });
  const texto = await r.text();
  assert.match(r.headers.get("content-type")!, /text\/csv/);
  assert.match(texto, /NUEVO-1;Bajo con patio;venta;150000/);

  // Otra agencia no puede importar en esta
  const otra = await t.agencias.crear({ nombre: "Otra" });
  await t.usuarios.crear({ email: "otra@x.es", nombre: "Otra", contrasena: "contrasena-larga-1", rol: "admin", agenciaId: otra.id });
  const cookieOtra = (await t.entrar("otra@x.es"))!;
  assert.equal((await t.pedir("POST", `${t.A}/inmuebles/importar`, { csv, aplicar: true }, cookieOtra)).status, 403);
});
