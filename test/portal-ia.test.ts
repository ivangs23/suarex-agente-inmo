import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { portalDelEmail } from "../src/portalIA.js";
import { Incidencias } from "../src/incidencias.js";

const lectura = (d: Partial<Record<"tipo" | "motivo" | "nombre" | "email" | "telefono" | "referencia" | "mensaje", string | null>>) => ({
  texto: JSON.stringify({ tipo: "cliente", motivo: "Una persona pide información", nombre: null, email: null, telefono: null, referencia: null, mensaje: null, ...d }),
});

// Un aviso de Idealista con un formato que el lector fijo no conoce (sin «Referencia:» ni «Teléfono:»)
const AVISO_IDEALISTA = {
  From: "idealista <noreply@idealista.com>",
  Subject: "Laura Gómez está interesada en tu anuncio",
  TextBody: "Hola Brisa Mediterránea,\n\nLaura Gómez (laura@x.com) te ha escrito sobre tu piso en Ruzafa (ref. BM-101):\n\n«Hola, ¿se puede ver el sábado?»\n\nResponde desde idealista.com/pro",
};

test("portalDelEmail: por remitente, por asunto y en reenvíos; no por un cliente que nombra el portal", () => {
  assert.equal(portalDelEmail({ de: "noreply@idealista.com", asunto: "Nuevo mensaje", completo: "" }), "idealista");
  assert.equal(portalDelEmail({ de: "avisos@mail.fotocasa.es", asunto: "Contacto", completo: "" }), "fotocasa");
  assert.equal(portalDelEmail({ de: "oficina@brisa.es", asunto: "Nuevo contacto de Habitaclia", completo: "" }), "habitaclia");
  assert.equal(portalDelEmail({ de: "oficina@brisa.es", asunto: "RV: Nuevo contacto", completo: "De: avisos@pisos.com\n..." }), "pisos.com");
  assert.equal(portalDelEmail({ de: "laura@x.com", asunto: "Piso de Ruzafa", completo: "Lo vi en idealista.com, ¿sigue libre?" }), null);
  assert.equal(portalDelEmail({ de: "laura@x.com", asunto: "Piso de Ruzafa", completo: "" }), null);
});

test("aviso de portal con formato desconocido: la IA lo lee y el lead entra y se contesta", async (tc) => {
  const t = await montar(tc, [
    [lectura({ nombre: "Laura Gómez", email: "laura@x.com", referencia: "BM-101", mensaje: "Hola, ¿se puede ver el sábado?" })],
    [{ texto: "¡Hola Laura! Soy el asistente automático de Brisa Mediterránea." }],
  ]);
  const ag = await t.agencias.porId(t.demo.id);
  const r = await fetch(`${t.base}/webhooks/email/${ag!.emailToken}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(AVISO_IDEALISTA) });
  assert.equal(r.status, 202, "aunque venga de un no-reply, no se descarta");
  await new Promise((res) => setTimeout(res, 50));
  await t.motor.esperar();

  const [lead] = await t.repo.leads();
  assert.equal(lead.email, "laura@x.com");
  assert.equal(lead.nombre, "Laura Gómez");
  assert.equal(lead.origen, "idealista");
  assert.equal(lead.inmuebleRef, "BM-101");
  assert.ok(t.correos.some((c) => c.para === "laura@x.com"), "se le contesta a ella, no al portal");
  // La petición a la IA lleva el email entero y pide JSON
  const p = t.modelo.peticiones[0];
  assert.ok(JSON.stringify(p.messages).includes("se puede ver el sábado"));
  assert.equal((p.output_config as { format?: { type: string } }).format?.type, "json_schema");
});

test("publicidad del portal: no se crea contacto ni se contesta", async (tc) => {
  const t = await montar(tc, [[lectura({ tipo: "publicidad", motivo: "Boletín con novedades del portal" })]]);
  const ag = await t.agencias.porId(t.demo.id);
  await fetch(`${t.base}/webhooks/email/${ag!.emailToken}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ From: "newsletter@fotocasa.es", Subject: "Novedades de diciembre para profesionales", TextBody: "Descubre las nuevas herramientas de Fotocasa Pro." }),
  });
  await new Promise((res) => setTimeout(res, 50));
  await t.motor.esperar();
  assert.equal(t.modelo.consumidos(), 1);
  assert.equal((await t.repo.leads()).length, 0);
  assert.equal(t.correos.length, 0);
});

test("aviso de portal sin datos de contacto o ilegible: queda en el CRM para una persona y no se pierde", async (tc) => {
  const t = await montar(tc, [[lectura({ nombre: "Pedro", mensaje: "Me interesa" })], [{ texto: "esto no es JSON" }]]);
  const ag = await t.agencias.porId(t.demo.id);
  const enviar = (asunto: string) =>
    fetch(`${t.base}/webhooks/email/${ag!.emailToken}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ From: "noreply@idealista.com", Subject: asunto, TextBody: "Pedro te ha escrito: Me interesa" }) });

  await enviar("Nuevo interesado A");
  await new Promise((res) => setTimeout(res, 50));
  await t.motor.esperar();
  await enviar("Nuevo interesado B");
  await new Promise((res) => setTimeout(res, 50));
  await t.motor.esperar();

  const leads = await t.repo.leads();
  assert.equal(leads.length, 2);
  assert.ok(leads.every((l) => l.estado === "humano" && l.origen === "idealista"));
  assert.ok(leads.every((l) => l.mensajes[0].texto.includes("Me interesa")), "el email original queda en la conversación");
  const avisos = await t.repo.avisos();
  assert.equal(avisos.filter((a) => a.urgencia === "alta" && a.texto.includes("revisar a mano")).length, 2);
  // Solo avisos internos (equipo y SuarEx): nunca una respuesta al portal
  assert.ok(t.correos.every((c) => !c.para.includes("idealista")));
  assert.equal(t.correos.filter((c) => c.para === "yo@suarex.es").length, 1, "una sola incidencia aunque falle más de una vez");
  // El fallo de lectura abre una incidencia automática para SuarEx
  const inc = await new Incidencias(t.db, t.ahora).listar({ agenciaId: t.demo.id });
  assert.ok(inc.some((i) => i.tipo === "automatica" && i.titulo.includes("aviso de portal")));
});
