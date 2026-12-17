import { test } from "node:test";
import assert from "node:assert/strict";
import { huecosLibres } from "../src/calendario.js";
import { LUNES_10H } from "./ayudas.js";
import { montar } from "./montaje.js";

async function idMarta(t: Awaited<ReturnType<typeof montar>>) {
  return (await t.repo.comerciales()).find((c) => c.nombre === "Marta Ruiz")!.id;
}

const LAURA = { portal: "idealista", ref: "BM-101", nombre: "Laura Gómez", email: "laura@example.com", telefono: "612 345 678", mensaje: "¿Sigue disponible? Quiero verlo esta semana." };

test("lead de portal: responde por email, guarda datos y abre WhatsApp con plantilla", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "ver_inmueble", entrada: { ref: "BM-101" } } }, { herramienta: { nombre: "guardar_datos_lead", entrada: { inmueble_ref: "BM-101", operacion: "compra" } } }],
    [{ texto: "Asunto: Re: Tu consulta\n\nHola Laura, soy Lucía, el asistente automático... Sigue disponible." }],
  ]);
  const { leadId } = await t.post(t.A + "/sim/portal", LAURA);
  const lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.origen, "idealista");
  assert.equal(lead.comercialId, await idMarta(t));
  assert.equal(lead.estado, "conversando");
  assert.equal(lead.cualificacion.operacion, "compra");

  const [entrada, respuesta, plantilla] = lead.mensajes;
  assert.equal(entrada.de, "lead");
  assert.equal(respuesta.de, "agente");
  assert.equal(respuesta.canal, "email");
  assert.equal(respuesta.asunto, "Re: Tu consulta sobre Piso reformado con balcón en Ruzafa (BM-101)");
  assert.match(respuesta.texto, /^Hola Laura/, "quita la línea de asunto que añada el modelo");
  assert.equal(plantilla.canal, "whatsapp");
  assert.equal(plantilla.plantilla, "primer_contacto_lead");
  assert.match(plantilla.texto, /^Hola Laura, soy Lucía/);
  assert.ok(lead.primeraRespuestaEn);

  // La petición al modelo lleva lo necesario
  const p = t.modelo.peticiones[0];
  assert.equal(p.model, "claude-opus-5-5");
  assert.equal(p.fallbacks, "default");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(p.tools?.length, 16);
  const sistema = (p.system as { text: string; cache_control: unknown }[])[0];
  assert.ok(sistema.cache_control, "el prompt de sistema se cachea");
  assert.doesNotMatch(sistema.text, /2026/, "el prompt de sistema no lleva la fecha (rompería la caché)");
  const primerUsuario = JSON.stringify(p.messages[0]);
  assert.match(primerUsuario, /\[Canal: email · lunes, 14 de diciembre de 2026/);
  assert.match(primerUsuario, /portal idealista por el inmueble BM-101/);
  // Segunda llamada: resultados de las dos herramientas en un único mensaje
  const ultimo = t.modelo.peticiones[1].messages.at(-1)!;
  assert.equal(ultimo.role, "user");
  assert.equal((ultimo.content as unknown[]).length, 2);
});

test("WhatsApp: agrupa mensajes seguidos, ofrece huecos reales y agenda la visita", async (tc) => {
  const guion: Parameters<typeof montar>[1] = [];
  const t = await montar(tc, guion);
  const marta = await idMarta(t);
  const huecos = huecosLibres(t.demo.config, marta, [], LUNES_10H);
  guion.push(
    // Turno 1 (dos mensajes agrupados)
    [{ herramienta: { nombre: "guardar_datos_lead", entrada: { nombre: "Laura Gómez", inmueble_ref: "BM-101", operacion: "compra", presupuesto: "hasta 300.000 €", plazo: "1-2 meses", financiacion: "hipoteca preaprobada", temperatura: "caliente" } } }, { herramienta: { nombre: "ver_huecos_visita", entrada: { ref: "BM-101" } } }],
    [{ texto: `Te puedo ofrecer ${huecos[0].texto} o ${huecos[1].texto}. ¿Cuál te va mejor?` }],
    // Turno 2
    [{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: huecos[1].inicio } } }],
    [{ herramienta: { nombre: "avisar_comercial", entrada: { resumen: "Laura, compra, caliente. Visita agendada.", urgencia: "normal" } } }],
    [{ texto: "¡Hecho! Te espera Marta." }],
  );
  const tel = "+34 612 345 678";
  await t.post(t.A + "/sim/whatsapp", { telefono: tel, nombre: "Laura", texto: "Hola, ¿el piso de Ruzafa sigue?" });
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "612345678", texto: "Busco comprar, hasta 300.000, con hipoteca preaprobada, en 1-2 meses" });
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 2, "los dos mensajes se responden en un solo turno");
  assert.equal((await t.repo.leads()).length, 1, "el mismo teléfono en otro formato es el mismo contacto");
  const enviado = JSON.stringify(t.modelo.peticiones[0].messages[0]);
  assert.match(enviado, /sigue\?.*\\nBusco comprar/);

  await t.post(t.A + "/sim/whatsapp", { telefono: tel, texto: "El segundo me va bien" });
  await t.motor.esperar();
  const lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.estado, "visita_agendada");
  assert.equal(lead.temperatura, "caliente");
  const [visita] = (await t.repo.visitas());
  assert.equal(visita.inicio, huecos[1].inicio);
  assert.equal(visita.comercialId, marta);
  assert.deepEqual((await t.repo.avisos()).map((a) => a.tipo).sort(), ["resumen", "visita"]);
  assert.equal(lead.mensajes.at(-1)!.texto, "¡Hecho! Te espera Marta.");

  const { json: estado } = await t.pedir("GET", t.A + "/estado");
  assert.equal(estado.metricas.visitas, 1);
  assert.equal(estado.metricas.calientes, 1);
  assert.equal(estado.leads[0].historial, undefined, "el historial del modelo no se expone en la API");
});

test("no deja agendar sin teléfono y le devuelve el error al modelo", async (tc) => {
  const guion: Parameters<typeof montar>[1] = [];
  const t = await montar(tc, guion);
  const huecos = huecosLibres(t.demo.config, await idMarta(t), [], LUNES_10H);
  guion.push(
    [{ herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: huecos[0].inicio } } }],
    [{ texto: "Para reservarte la visita necesito tu nombre y un teléfono." }],
  );
  await t.post(t.A + "/sim/email", { de: "pepe@example.com", asunto: "Piso Ruzafa", texto: "Quiero verlo mañana a primera hora" });
  await t.motor.esperar();
  const resultado = (t.modelo.peticiones[1].messages.at(-1)!.content as any[])[0];
  assert.equal(resultado.is_error, true);
  assert.match(resultado.content, /nombre y el teléfono/);
  assert.equal((await t.repo.visitas()).length, 0);
});

test("paso a persona: el agente se calla, avisa y el comercial puede responder y devolverlo", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "pasar_a_humano", entrada: { motivo: "Quiere negociar el precio", resumen: "Ofrece 260.000 por BM-101" } } }],
    [{ texto: "Un compañero te escribe en breve." }],
    [{ texto: "Perfecto, cuéntame qué más necesitas." }],
  ]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "600111222", nombre: "Pedro", texto: "¿Aceptaríais 260.000?" });
  await t.motor.esperar();
  assert.equal((await t.repo.lead(leadId))!.estado, "humano");
  await t.post(t.A + "/sim/whatsapp", { telefono: "600111222", texto: "¿Hola?" });
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 2, "no llama al modelo mientras lo lleva una persona");
  assert.equal((await t.repo.avisos()).filter((a) => a.urgencia === "alta").length, 2);

  await t.post(`${t.A}/leads/${leadId}/responder`, { texto: "Hola Pedro, soy Marta. Lo consulto con la propiedad." });
  await t.post(`${t.A}/leads/${leadId}/devolver`, {});
  await t.post(t.A + "/sim/whatsapp", { telefono: "600111222", texto: "Gracias. ¿Tiene trastero?" });
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 3);
  assert.match(JSON.stringify(t.modelo.peticiones[2].messages), /Admin Brisa, de la agencia, ha escrito al contacto/);
});

test("al devolverlo al asistente, contesta lo que el contacto escribió mientras lo llevaba una persona", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "pasar_a_humano", entrada: { motivo: "Pide un comercial", resumen: "Quiere hablar con alguien" } } }],
    [{ texto: "Un compañero te escribe en breve." }],
    [{ texto: "¡Hola de nuevo! ¿En qué te ayudo?" }],
  ]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "600333444", nombre: "Lola", texto: "Quiero hablar con un comercial" });
  await t.motor.esperar();
  assert.equal((await t.repo.lead(leadId))!.estado, "humano");
  await t.post(t.A + "/sim/whatsapp", { telefono: "600333444", texto: "hola" });
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 2);

  await t.post(`${t.A}/leads/${leadId}/devolver`, {});
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 3, "el asistente contesta el mensaje pendiente");
  assert.match(JSON.stringify(t.modelo.peticiones[2].messages.at(-1)), /hola/);
  assert.equal((await t.repo.lead(leadId))!.mensajes.at(-1)!.de, "agente");
});

test("seguimientos: email con el modelo; WhatsApp fuera de 24 h con plantilla", async (tc) => {
  const t = await montar(tc, [
    [{ texto: "Hola, te cuento..." }], // respuesta al email
    [{ texto: "Hola, te escribo..." }], // respuesta al WhatsApp
    [{ texto: "¿Pudiste ver la info? Si quieres te propongo hora." }], // seguimiento por email
  ]);
  await t.post(t.A + "/sim/email", { de: "ana@example.com", nombre: "Ana", asunto: "Consulta", texto: "Info del ático" });
  const { leadId: wa } = await t.post(t.A + "/sim/whatsapp", { telefono: "699000111", nombre: "Rosa", texto: "Hola" });
  await t.motor.esperar();

  assert.deepEqual(await t.motor.seguimientos(t.demo.id), [], "aún no toca");
  t.mover(25 * 3_600_000);
  const enviados = await t.motor.seguimientos(t.demo.id);
  assert.equal(enviados.length, 2);
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 3, "la plantilla de WhatsApp no gasta llamada al modelo");
  const ultimoWa = (await t.repo.lead(wa))!.mensajes.at(-1)!;
  assert.equal(ultimoWa.plantilla, "seguimiento_visita");
  assert.match(JSON.stringify(t.modelo.peticiones[2].messages.at(-1)), /Es el seguimiento 1 de 3/);
});

test("BAJA en WhatsApp descarta el contacto y no responde", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola" }]]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "611000000", texto: "Hola" });
  await t.motor.esperar();
  await t.post(t.A + "/sim/whatsapp", { telefono: "611000000", texto: "BAJA" });
  await t.motor.esperar();
  assert.equal((await t.repo.lead(leadId))!.estado, "descartado");
  assert.equal(t.modelo.consumidos(), 1);
});

test("las notas internas del modelo entre paréntesis o «[sin respuesta]» no se envían al contacto", async (tc) => {
  const t = await montar(tc, [
    [{ texto: "Hola, soy Lucía. ¿Buscas compra o alquiler?" }],
    [{ texto: "(Este «si» responde a la pregunta de Iván, así que no le escribo para no pisarle la conversación.)" }],
    [{ texto: "[sin respuesta]" }],
    [{ texto: "Genial, ¿qué presupuesto manejas?\n\n(Nota: todavía falta saber la zona.)" }],
  ]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "600555666", nombre: "Iván", texto: "hola" });
  await t.motor.esperar();
  for (const texto of ["si", "vale", "compra"]) {
    await t.post(t.A + "/sim/whatsapp", { telefono: "600555666", texto });
    await t.motor.esperar();
  }
  assert.equal(t.modelo.consumidos(), 4);
  const delAsistente = (await t.repo.lead(leadId))!.mensajes.filter((m) => m.de === "agente").map((m) => m.texto);
  assert.deepEqual(delAsistente, ["Hola, soy Lucía. ¿Buscas compra o alquiler?", "Genial, ¿qué presupuesto manejas?"]);
});

test("al devolverlo, el asistente sabe que vuelve a atender al contacto", async (tc) => {
  const t = await montar(tc, [
    [{ herramienta: { nombre: "pasar_a_humano", entrada: { motivo: "Pide un comercial", resumen: "Quiere hablar con alguien" } } }],
    [{ texto: "Un compañero te escribe en breve." }],
    [{ texto: "Perfecto, entonces buscas en Valencia. ¿Qué presupuesto tienes?" }],
  ]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "600777888", nombre: "Iván", texto: "Quiero hablar con alguien" });
  await t.motor.esperar();
  await t.post(`${t.A}/leads/${leadId}/responder`, { texto: "¿Eres de España?" });
  await t.post(`${t.A}/leads/${leadId}/devolver`, {});
  await t.post(t.A + "/sim/whatsapp", { telefono: "600777888", texto: "si" });
  await t.motor.esperar();
  assert.match(JSON.stringify(t.modelo.peticiones[2].messages), /la agencia te devuelve la conversación/);
  assert.equal((await t.repo.lead(leadId))!.mensajes.at(-1)!.texto, "Perfecto, entonces buscas en Valencia. ¿Qué presupuesto tienes?");
});

test("envía lo que el modelo escribe junto a una herramienta aunque luego responda «[sin respuesta]»", async (tc) => {
  const t = await montar(tc, [
    [{ texto: "Hola, soy Lucía. ¿Qué zona y presupuesto buscas?" }, { herramienta: { nombre: "guardar_datos_lead", entrada: { operacion: "compra" } } }],
    [{ texto: "[sin respuesta]" }],
  ]);
  const { leadId } = await t.post(t.A + "/sim/whatsapp", { telefono: "600999000", nombre: "Iván", texto: "hola me gustaria comprar un piso en valencia" });
  await t.motor.esperar();
  const lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.cualificacion.operacion, "compra");
  assert.deepEqual(lead.mensajes.filter((m) => m.de === "agente").map((m) => m.texto), ["Hola, soy Lucía. ¿Qué zona y presupuesto buscas?"]);
});
