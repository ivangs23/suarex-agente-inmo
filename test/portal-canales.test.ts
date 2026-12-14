import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { emailDePortalDeEjemplo, esEmailDePortal, leerEmailPortal } from "../src/portal.js";
import { firmaWhatsAppValida, mensajesWhatsApp, rellenarPlantilla } from "../src/canales.js";

test("lee el email de aviso de un portal", () => {
  const e = emailDePortalDeEjemplo({ portal: "idealista", ref: "BM-101", nombre: "Laura Gómez", email: "l@example.com", telefono: "612 345 678", mensaje: "Hola.\n¿Se puede ver el jueves?" });
  assert.ok(esEmailDePortal(e.asunto, e.texto));
  const l = leerEmailPortal(e.asunto, e.texto);
  assert.deepEqual(l, { portal: "idealista", ref: "BM-101", nombre: "Laura Gómez", email: "l@example.com", telefono: "612 345 678", mensaje: "Hola.\n¿Se puede ver el jueves?" });
});

test("un email normal no se confunde con uno de portal", () => {
  assert.equal(esEmailDePortal("Re: Tu consulta", "Gracias, el jueves me va bien"), false);
});

test("extrae mensajes del webhook de WhatsApp Cloud API", () => {
  const payload = { entry: [{ changes: [{ value: {
    metadata: { phone_number_id: "111" },
    contacts: [{ wa_id: "34611223344", profile: { name: "Sergio" } }],
    messages: [
      { from: "34611223344", id: "wamid.1", type: "text", text: { body: "Hola" } },
      { from: "34611223344", id: "wamid.2", type: "audio", audio: {} },
    ],
  } }] }] };
  const m = mensajesWhatsApp(payload);
  assert.equal(m.length, 2);
  assert.deepEqual(m[0], { phoneNumberId: "111", telefono: "34611223344", nombre: "Sergio", texto: "Hola", idMeta: "wamid.1" });
  assert.match(m[1].texto, /audio/);
});

test("rellena los parámetros de una plantilla", () => {
  assert.equal(rellenarPlantilla("Hola {{1}}, ¿sigues interesado en {{2}}?", ["Ana", "el ático"]), "Hola Ana, ¿sigues interesado en el ático?");
});

test("firma de webhook de WhatsApp", () => {
  const cuerpo = Buffer.from('{"a":1}');
  const firma = "sha256=" + crypto.createHmac("sha256", "secreto").update(cuerpo).digest("hex");
  assert.equal(firmaWhatsAppValida(cuerpo, firma, "secreto"), true);
  assert.equal(firmaWhatsAppValida(cuerpo, "sha256=" + "0".repeat(64), "secreto"), false);
  assert.equal(firmaWhatsAppValida(cuerpo, undefined, "secreto"), false);
});

test("cifrado de credenciales: ida y vuelta y detección de manipulación", async () => {
  const { cifrar, descifrar } = await import("../src/cifrado.js");
  const c = cifrar('{"token":"EAAG-secreto"}');
  assert.doesNotMatch(c, /secreto/);
  assert.equal(descifrar(c), '{"token":"EAAG-secreto"}');
  const partes = c.split(".");
  partes[3] = Buffer.from("otra cosa").toString("base64");
  assert.throws(() => descifrar(partes.join(".")));
});
