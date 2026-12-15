import test from "node:test";
import assert from "node:assert/strict";
import { calidadesDe, convertirInmopc, direccionPublica, esFotoInmopc } from "../src/importarInmopc.js";
import { montar } from "./montaje.js";

const comerciales = [{ id: "c1", nombre: "Ana", email: "ana@example.com", telefono: "", zonas: [], activo: true }];

const exportacion = {
  inmuebles: [
    {
      ref: "900", tipo: "Piso", oper: "Venta", estado: "Disponible", precio: "90.000 €", zona: "San Jose", pob: "Almendralejo",
      util: "115", const: "120", planta: "2ª Planta", dorm: "4", ban: "2", asc: "1", trast: "1",
      dir: "Calle Mayor, 2, 2ª Planta, Puerta: D, C.P: 06200, Almendralejo (Badajoz)",
      desc: "Piso luminoso para entrar a vivir.", sit: { "Estado General": "Buen Estado", "Antigüedad": "1998", "G.Comunidad": "50 €" },
      cal: "Ventanas:Climalit", car: "Comedor, Baños, Acceso desde la calle", alr: "Parque Público, Colegios",
      fotos: "808491900:1,2,5", prop: "Rosa Propietaria|||699 000 111|rosa@example.com", capt: "Internet-Pagina Web", alta: "04/03/2024",
    },
    { ref: "901", tipo: "Local Com.", oper: "Alquiler", estado: "Reservado", precio: "500 €", zona: "Centro", pob: "Almendralejo", util: "150" },
    { ref: "902", tipo: "Garaje", oper: "Traspaso", estado: "Disponible", precio: "15.000 €" },
    { ref: "903", tipo: "Solar", oper: "Venta", estado: "Disponible", precio: "0 €" },
  ],
  demandas: [
    { "Cod.": "10", Cliente: "Lucía", Movil: "600111222", "Oper.": "Venta", "Valor Máx.": "120.000 €", "Tipo Inmueble": "Piso", "Dorm.": "3", Zona: "Almendralejo (Centro...", "Fec. Alta": "01/02/2024" },
    { "Cod.": "11", Cliente: "Lucía", Movil: "600111222", "Oper.": "Venta", "Valor Máx.": "130.000 €", "Tipo Inmueble": "Piso", "Dorm.": "3" },
    { "Cod.": "12", Cliente: "Pedro", "Tel. Domicilio": "924000111", "Oper.": "Alquiler", "Valor Máx.": "600 €", "Tipo Inmueble": "Piso", "Dorm.": "0", Observaciones: "Con mascota. Interesado en la referencia 901" },
    { "Cod.": "13", Cliente: "Sin teléfono", "Oper.": "Venta" },
  ],
};

test("InmoPC: convierte la cartera activa sin la dirección exacta y con su ficha", () => {
  const r = convertirInmopc(exportacion, comerciales);
  assert.deepEqual(r.inmuebles.map((i) => i.ref), ["900", "901"]);
  const piso = r.inmuebles[0];
  assert.equal(piso.titulo, "Piso de 4 dormitorios en venta en San Jose (Almendralejo)");
  assert.equal(piso.precio, 90000);
  assert.equal(piso.direccion, "Calle Mayor, Almendralejo");
  assert.equal(piso.m2, 115);
  assert.equal(piso.comunidad, 50);
  assert.deepEqual(piso.extras, ["Ascensor", "Trastero", "Comedor"]);
  assert.equal(piso.descripcion, "Piso luminoso para entrar a vivir.");
  assert.deepEqual(piso.ficha, {
    conservacion: "Buen Estado", antiguedad: "1998", m2Construidos: 120,
    calidades: { Ventanas: "Climalit" }, cerca: ["Parque Público", "Colegios"],
  });
  assert.deepEqual(piso.privado, { propietario: "Rosa Propietaria", telefono: "699000111", email: "rosa@example.com", captacion: "Web", alta: "04/03/2024" });
  assert.equal(r.inmuebles[1].privado && Object.keys(r.inmuebles[1].privado).length, 0);
  assert.equal(r.inmuebles[1].operacion, "alquiler");
  assert.equal(r.inmuebles[1].estado, "reservado");
  assert.equal(r.inmuebles[1].titulo, "Local comercial en alquiler en Centro (Almendralejo)");
  assert.deepEqual(r.fotos["900"], [1, 2, 5].map((k) => `https://storage.inmovirtual.es/fotos/inmuebles/80849/808491900_${k}.jpg`));
  assert.deepEqual(r.errores.map((e) => e.ref), ["902", "903"]);
});

test("InmoPC: un contacto por teléfono, con lo que busca en su demanda más reciente", () => {
  const r = convertirInmopc(exportacion, comerciales);
  assert.equal(r.descartadas, 1, "solo la que no tiene teléfono: las repetidas pasan a ser búsquedas");
  assert.deepEqual(r.contactos.map((c) => [c.nombre, c.telefono]), [["Pedro", "924000111"], ["Lucía", "600111222"]]);
  assert.deepEqual(r.contactos[0].cualificacion, { operacion: "alquiler", presupuesto: "hasta 600 €/mes", preferencias: "piso" });
  assert.match(r.contactos[0].notas, /código 12[\s\S]*Con mascota/);
  assert.equal(r.contactos[0].inmuebleRef, "901");
  assert.equal(r.contactos[1].inmuebleRef, undefined);
  assert.deepEqual(r.contactos[1].cualificacion, { operacion: "compra", presupuesto: "hasta 130.000 €", preferencias: "piso, 3 dormitorios" });
  assert.deepEqual(r.contactos[1].busquedas.map((b) => b.precioMax), [130000, 120000]);
});

test("InmoPC: lee las calidades por apartados", () => {
  assert.deepEqual(
    calidadesDe("Tipo de Suelo:Cerámica - Madera Ventanas:PVC/ Climalit Amueblado:Cocina Amueblada Climatización:Split salon y dormitorio principal Calefacción:Calefaccion de gas radiadores Cocina:Americana - Amueblada sin elc."),
    { Suelo: "Cerámica - Madera", Ventanas: "PVC/ Climalit", Amueblado: "Cocina Amueblada", Climatización: "Split salon y dormitorio principal", Calefacción: "Calefaccion de gas radiadores", Cocina: "Americana - Amueblada sin elc" },
  );
  assert.deepEqual(calidadesDe(undefined), {});
});

test("InmoPC: solo se descargan fotos de su almacén", () => {
  assert.ok(esFotoInmopc("https://storage.inmovirtual.es/fotos/inmuebles/80849/808491528_9.jpg"));
  assert.ok(!esFotoInmopc("https://evil.example/fotos/inmuebles/80849/808491528_9.jpg"));
  assert.ok(!esFotoInmopc("http://storage.inmovirtual.es/fotos/inmuebles/80849/808491528_9.jpg"));
  assert.ok(!esFotoInmopc("https://storage.inmovirtual.es/otra/cosa.jpg"));
  assert.equal(direccionPublica("Arco Aguero, Bajo, C.P: 00604, Badajoz", ""), "Arco Aguero, Badajoz");
});

test("API InmoPC: vista previa, importación de pisos, contactos y fotos", async (tc) => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
  const pedidas: string[] = [];
  const t = await montar(tc, [], { descargarFoto: async (url) => (pedidas.push(url), jpeg) });
  const previa = await t.post(`${t.A}/importar/inmopc`, { datos: exportacion, aplicar: false });
  assert.deepEqual([previa.inmuebles, previa.nuevos, previa.contactos, previa.fotos, previa.aplicado], [2, 2, 2, 3, false]);
  assert.ok(!(await t.repo.inmuebles()).some((i) => i.ref === "900"));

  const hecho = await t.post(`${t.A}/importar/inmopc`, { datos: exportacion, aplicar: true });
  assert.equal(hecho.aplicado, true);
  const piso = (await t.repo.inmuebles()).find((i) => i.ref === "900")!;
  assert.match(piso.descripcion!, /luminoso/);
  const leads = await t.repo.leads(100);
  const lucia = leads.find((l) => l.telefono === "600111222")!;
  assert.equal(lucia.estado, "cualificado");
  assert.equal(lucia.origen, "inmopc");
  assert.equal(lucia.cualificacion.presupuesto, "hasta 130.000 €");
  assert.equal(lucia.busquedas?.length, 2);

  // Las fotos llegan en segundo plano
  for (let k = 0; k < 50 && ((await t.repo.inmuebles()).find((i) => i.ref === "900")!.fotos?.length ?? 0) < 3; k++) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await t.repo.inmuebles()).find((i) => i.ref === "900")!.fotos?.length, 3);
  assert.equal(pedidas.length, 3);

  // Repetirlo no duplica contactos ni fotos
  const otra = await t.post(`${t.A}/importar/inmopc`, { datos: exportacion, aplicar: false });
  assert.deepEqual([otra.contactos, otra.contactosYaExistentes, otra.fotos, otra.actualizados, otra.busquedas], [0, 2, 0, 2, 0]);

  assert.equal((await t.pedir("POST", `${t.A}/importar/inmopc`, { datos: "x" })).status, 400);
});
