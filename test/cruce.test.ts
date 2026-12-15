import { test } from "node:test";
import assert from "node:assert/strict";
import { montar, CLAVE } from "./montaje.js";
import { busquedaDe, encaja, leerHabitaciones, leerPresupuesto, motivoDeCambio } from "../src/cruce.js";
import type { Inmueble, Lead } from "../src/tipos.js";

// JPEG mínimo: con la firma basta para la validación del servidor
const JPEG = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 0xff, 0xd9]).toString("base64");

const piso = (x: Partial<Inmueble>): Inmueble => ({
  ref: "X-1", titulo: "Piso", operacion: "venta", precio: 290000, barrio: "Ruzafa", direccion: "", m2: 90, habitaciones: 3, banos: 1, planta: "", extras: [], estado: "disponible", comercial: "c", ...x,
});

test("cruce: lee el presupuesto y las habitaciones como los dice la gente", () => {
  assert.equal(leerPresupuesto("hasta 300.000 €"), 300000);
  assert.equal(leerPresupuesto("300k"), 300000);
  assert.equal(leerPresupuesto("unos 300 mil"), 300000);
  assert.equal(leerPresupuesto("entre 200 y 250 mil"), 250000);
  assert.equal(leerPresupuesto("1,2 millones"), 1200000);
  assert.equal(leerPresupuesto("900 €/mes", "alquiler"), 900);
  assert.equal(leerPresupuesto("250", "venta"), 250000, "en compra, un número pequeño son miles");
  assert.equal(leerPresupuesto("no lo sé"), null);
  assert.equal(leerHabitaciones("3 habitaciones, con terraza"), 3);
  assert.equal(leerHabitaciones("mínimo 2 dormitorios"), 2);
  assert.equal(leerHabitaciones("con garaje"), null);
});

test("cruce: encaja por operación, presupuesto, zona y habitaciones, con sus razones", () => {
  const cartera = [piso({ ref: "A", barrio: "Extramurs", precio: 360000, habitaciones: 2 }), piso({ ref: "B", barrio: "Ruzafa" })];
  const lead = { estado: "conversando", inmuebleRef: "A", cualificacion: { operacion: "compra", presupuesto: "hasta 300.000 €", preferencias: "3 habitaciones en Ruzafa" } } as unknown as Lead;
  const b = busquedaDe(lead, cartera);
  assert.equal(b.operacion, "venta");
  assert.deepEqual(b.zonas.sort(), ["Extramurs", "Ruzafa"]);
  const r = encaja(b, cartera[1])!;
  assert.equal(r.puntos, 8);
  assert.match(r.razones.join(" | "), /presupuesto.*zona que busca \(Ruzafa\).*pide 3 o más/);
  assert.equal(encaja(b, piso({ precio: 340000 })), null, "se pasa del presupuesto");
  assert.equal(encaja(b, piso({ operacion: "alquiler", precio: 900 })), null, "otra operación");
  assert.equal(encaja(b, piso({ habitaciones: 2 })), null, "le faltan habitaciones");
  assert.equal(encaja(b, piso({ barrio: "Paterna", habitaciones: 3, precio: 280000 })), null, "fuera de las zonas que ha dicho, no");

  // Sin presupuesto ni piso de referencia no se propone nada
  const vago = busquedaDe({ estado: "nuevo", cualificacion: { operacion: "compra" } } as unknown as Lead, cartera);
  assert.equal(encaja(vago, cartera[1]), null);

  assert.equal(motivoDeCambio(undefined, piso({})), "nuevo");
  assert.equal(motivoDeCambio(piso({ estado: "reservado" }), piso({})), "disponible");
  assert.equal(motivoDeCambio(piso({ precio: 300000 }), piso({ precio: 290000 })), "bajada");
  assert.equal(motivoDeCambio(piso({ precio: 280000 }), piso({ precio: 290000 })), null);
  assert.equal(motivoDeCambio(undefined, piso({ estado: "reservado" })), null);
});

test("cruce: un piso nuevo se propone a quien le encaja y el equipo decide si se envía", async (tc) => {
  const t = await montar(tc);
  const [c1] = await t.repo.comerciales();
  const ana = await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", nombre: "Ana López", telefono: "600111222", inmuebleRef: "BM-102" });
  await t.repo.actualizarLead(ana.id, { estado: "cualificado", cualificacion: { operacion: "compra", presupuesto: "hasta 300.000 €", preferencias: "3 habitaciones, Ruzafa o Campanar" } });
  const pedro = await t.repo.crearLead({ canal: "telegram", origen: "telegram", nombre: "Pedro", telegramChatId: "55" });
  await t.repo.actualizarLead(pedro.id, { cualificacion: { operacion: "alquiler", presupuesto: "900 €/mes" } });
  const descartada = await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", nombre: "Eva", telefono: "600999888" });
  await t.repo.actualizarLead(descartada.id, { estado: "descartado", cualificacion: { operacion: "compra", presupuesto: "300.000" } });

  const nuevo = { titulo: "Piso con terraza en Ruzafa", operacion: "venta", precio: 295000, barrio: "Ruzafa", direccion: "", m2: 95, habitaciones: 3, banos: 2, planta: "2ª", extras: [], estado: "disponible", comercial: c1.id, url: "https://brisa.example/BM-106" };
  const r = await t.pedir("PUT", `${t.A}/inmuebles/BM-106`, nuevo);
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.propuestas, 1, "solo a Ana: Pedro busca alquiler y Eva está descartada");

  let estado = (await t.pedir("GET", `${t.A}/estado`)).json;
  assert.equal(estado.propuestas.length, 1);
  const p = estado.propuestas[0];
  assert.equal(p.leadId, ana.id);
  assert.equal(p.motivo, "nuevo");
  assert.ok(p.razones.some((x: string) => /Ruzafa/.test(x)));
  assert.equal(p.soloPlantilla, true, "Ana no ha escrito por WhatsApp en 24 h");
  assert.equal(p.sinPlantilla, false);
  assert.match(p.texto, /^Hola Ana, soy Lucía.*Piso con terraza en Ruzafa \(295\.000 €, Ruzafa\)/, "se enseña la plantilla tal como saldrá");
  assert.equal(estado.inmuebles.find((i: Inmueble) => i.ref === "BM-106").url, "https://brisa.example/BM-106");

  // Fuera de las 24 h y sin la plantilla aprobada, no se puede enviar
  const ag = (await t.agencias.porId(t.demo.id))!;
  const { novedad_inmueble: _n, ...otras } = ag.config.whatsapp.plantillas;
  await t.agencias.actualizar(t.demo.id, { config: { ...ag.config, whatsapp: { ...ag.config.whatsapp, plantillas: otras } } });
  assert.equal((await t.pedir("GET", `${t.A}/estado`)).json.propuestas[0].sinPlantilla, true);
  const sin = await t.pedir("POST", `${t.A}/propuestas/${p.id}/enviar`, { texto: "Hola" });
  assert.equal(sin.status, 400);
  assert.match(sin.json.error, /novedad_inmueble/);

  // Con la ventana abierta, sale el texto que deja el equipo, firmado como la agencia
  await t.repo.anadirMensaje(ana.id, { de: "lead", canal: "whatsapp", texto: "Hola" });
  estado = (await t.pedir("GET", `${t.A}/estado`)).json;
  assert.equal(estado.propuestas[0].soloPlantilla, false);
  assert.match(estado.propuestas[0].texto, /^Hola Ana, soy Lucía, de .*Piso con terraza en Ruzafa, por 295\.000 €/);
  await t.usuarios.crear({ email: "marta@brisa.es", nombre: "Marta", contrasena: CLAVE, rol: "comercial", agenciaId: t.demo.id, comercialId: c1.id });
  const cookieMarta = (await t.entrar("marta@brisa.es"))!;
  const env = await t.pedir("POST", `${t.A}/propuestas/${p.id}/enviar`, { texto: "Ana, te paso este piso que te encaja." }, cookieMarta);
  assert.equal(env.status, 200, env.texto);
  const anaDespues = (await t.repo.lead(ana.id))!;
  assert.equal(anaDespues.mensajes.at(-1)!.texto, "Ana, te paso este piso que te encaja.");
  assert.equal(anaDespues.mensajes.at(-1)!.de, "comercial");
  const historial = JSON.stringify(await t.repo.historial(ana.id));
  assert.match(historial, /Marta.*le ha enviado al contacto un piso que le encaja, BM-106/, "el asistente sabe qué se le ha enviado");
  assert.equal((await t.pedir("GET", `${t.A}/estado`)).json.propuestas.length, 0);
  assert.equal((await t.pedir("POST", `${t.A}/propuestas/${p.id}/enviar`, { texto: "otra vez" })).status, 400, "no se envía dos veces");

  // Guardarlo igual no propone nada; si baja de precio, se vuelve a proponer
  assert.equal((await t.pedir("PUT", `${t.A}/inmuebles/BM-106`, nuevo)).json.propuestas, 0);
  assert.equal((await t.pedir("PUT", `${t.A}/inmuebles/BM-106`, { ...nuevo, precio: 285000 })).json.propuestas, 1);
  const [bajada] = (await t.pedir("GET", `${t.A}/estado`)).json.propuestas;
  assert.equal(bajada.motivo, "bajada");
  assert.match(bajada.texto, /ha bajado de precio.*285\.000 €/i);
  assert.equal((await t.pedir("POST", `${t.A}/propuestas/${bajada.id}/descartar`, {})).status, 200);
  assert.equal((await t.pedir("GET", `${t.A}/estado`)).json.propuestas.length, 0);

  // Desde la ficha: qué otros pisos le encajan, y prepararle uno a mano
  const encajan = (await t.pedir("GET", `${t.A}/leads/${ana.id}/encajan`)).json;
  assert.ok(encajan.some((x: { ref: string }) => x.ref === "BM-101"), JSON.stringify(encajan));
  const manual = await t.pedir("POST", `${t.A}/propuestas`, { leadId: ana.id, ref: "BM-101" }, cookieMarta);
  assert.equal(manual.status, 200, manual.texto);
  assert.equal(manual.json.motivo, "manual");
  assert.ok(manual.json.texto);

  // «¿A quién le encaja?» desde la cartera
  const cruzar = await t.pedir("POST", `${t.A}/inmuebles/BM-201/cruzar`, {});
  assert.equal(cruzar.status, 200, cruzar.texto);
  assert.deepEqual(cruzar.json.propuestas.map((x: { leadId: string }) => x.leadId), [], "BM-201 se pasa de los 900 €/mes de Pedro");
  assert.equal((await t.pedir("POST", `${t.A}/inmuebles/BM-104/cruzar`, {})).status, 400, "reservado");
});

test("fotos: el admin las sube y ordena, se sirven sin sesión y el asistente las envía", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "ver_inmueble", entrada: { ref: "BM-101" } } }, { herramienta: { nombre: "enviar_fotos", entrada: { ref: "BM-101", cuantas: 2 } } }],
    [{ texto: "Te acabo de pasar un par de fotos. ¿Quieres verlo esta semana?" }],
  ]);
  const [c1] = await t.repo.comerciales();
  const ids: string[] = [];
  for (let n = 0; n < 3; n++) {
    const r = await t.pedir("POST", `${t.A}/inmuebles/BM-101/fotos`, { foto: JPEG });
    assert.equal(r.status, 200, r.texto);
    ids.push(r.json.id);
  }
  assert.equal((await t.pedir("POST", `${t.A}/inmuebles/BM-101/fotos`, { foto: "data:text/plain;base64,aG9sYQ==" })).status, 400);
  assert.equal((await t.pedir("POST", `${t.A}/inmuebles/NO-EXISTE/fotos`, { foto: JPEG })).status, 404);
  await t.usuarios.crear({ email: "marta@brisa.es", nombre: "Marta", contrasena: CLAVE, rol: "comercial", agenciaId: t.demo.id, comercialId: c1.id });
  assert.equal((await t.pedir("POST", `${t.A}/inmuebles/BM-101/fotos`, { foto: JPEG }, (await t.entrar("marta@brisa.es"))!)).status, 403, "solo administración");

  // Orden y borrado
  const orden = (await t.pedir("PUT", `${t.A}/inmuebles/BM-101/fotos`, { orden: [ids[2], ids[0]] })).json.fotos;
  assert.deepEqual(orden, [ids[2], ids[0], ids[1]]);
  assert.equal((await t.pedir("DELETE", `${t.A}/inmuebles/BM-101/fotos/${ids[1]}`, {})).status, 200);
  const inm = (await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!;
  assert.deepEqual(inm.fotos, [ids[2], ids[0]]);

  // Editar la ficha no las pierde
  const { fotos: _f, ref: _r, ...ficha } = inm;
  assert.equal((await t.pedir("PUT", `${t.A}/inmuebles/BM-101`, { ...ficha, titulo: "Piso reformado en Ruzafa" })).status, 200);
  assert.deepEqual((await t.repo.inmuebles()).find((i) => i.ref === "BM-101")!.fotos, [ids[2], ids[0]]);

  // Públicas (WhatsApp y Telegram las descargan), pero solo con su id
  const foto = await fetch(`${t.base}/fotos/${ids[2]}.jpg`);
  assert.equal(foto.status, 200);
  assert.equal(foto.headers.get("content-type"), "image/jpeg");
  assert.equal((await fetch(`${t.base}/fotos/${ids[1]}.jpg`)).status, 404, "borrada");
  assert.equal((await fetch(`${t.base}/fotos/no-es-un-id.jpg`)).status, 404);

  // El asistente las envía por WhatsApp y quedan en la conversación
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "611222333", texto: "¿Tienes fotos del piso de Ruzafa?" });
  await t.motor.esperar();
  const lead = (await t.repo.lead(leadId))!;
  const conFotos = lead.mensajes.find((m) => m.adjuntos?.length);
  assert.ok(conFotos, JSON.stringify(lead.mensajes));
  assert.deepEqual(conFotos!.adjuntos!.map((a) => a.id), [ids[2], ids[0]]);
  assert.match(conFotos!.texto, /^2 fotos de Piso reformado en Ruzafa \(BM-101\)/);
  assert.equal(lead.mensajes.at(-1)!.texto, "Te acabo de pasar un par de fotos. ¿Quieres verlo esta semana?");
  const resultados = JSON.stringify(t.modelo.peticiones[1].messages.at(-1));
  assert.match(resultados, /2 fotos: envíalas con enviar_fotos/, "ver_inmueble dice cuántas fotos hay");
  assert.match(resultados, /enviadas.*2/);

  // Al borrar el inmueble se van sus fotos
  await t.pedir("DELETE", `${t.A}/inmuebles/BM-101`, {});
  assert.equal((await fetch(`${t.base}/fotos/${ids[2]}.jpg`)).status, 404);
});
