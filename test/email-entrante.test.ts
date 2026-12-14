import test from "node:test";
import assert from "node:assert/strict";
import { normalizarEmailEntrante, quitarCitas, htmlATexto, leerDireccion } from "../src/emailEntrante.js";
import { emailDePortalDeEjemplo } from "../src/portal.js";
import { montar } from "./montaje.js";

test("formatos de Postmark, CloudMailin, Mailgun y el propio", () => {
  const postmark = normalizarEmailEntrante({
    From: "laura@x.com", FromName: "Laura Gómez", FromFull: { Email: "Laura@X.com", Name: "Laura Gómez" },
    Subject: "Re: Piso en Ruzafa", TextBody: "Vale, el martes me va bien.\n\nEl lun, 14 dic 2026 a las 10:00, Brisa <a@b.es> escribió:\n> ¿Te va bien el martes?",
    Headers: [{ Name: "Message-ID", Value: "<1@x>" }],
  })!;
  assert.deepEqual([postmark.de, postmark.nombre, postmark.asunto, postmark.texto, postmark.automatico], ["laura@x.com", "Laura Gómez", "Re: Piso en Ruzafa", "Vale, el martes me va bien.", false]);

  const cloudmailin = normalizarEmailEntrante({ envelope: { from: "bounce@x.com" }, headers: { from: '"Carlos Martí" <carlos@y.es>', subject: "Consulta" }, plain: "¿Admitís perros?" })!;
  assert.deepEqual([cloudmailin.de, cloudmailin.nombre, cloudmailin.texto], ["carlos@y.es", "Carlos Martí", "¿Admitís perros?"]);

  const mailgun = normalizarEmailEntrante({ sender: "ana@z.com", from: "Ana <ana@z.com>", subject: "Hola", "body-plain": "Hola\n> cita", "stripped-text": "Hola" })!;
  assert.deepEqual([mailgun.de, mailgun.nombre, mailgun.texto], ["ana@z.com", "Ana", "Hola"]);

  const propio = normalizarEmailEntrante({ from: "jose@w.es", fromName: "José", subject: "Vender", html: "<p>Quiero <b>vender</b></p><p>mi piso</p>" })!;
  assert.equal(propio.texto, "Quiero vender\nmi piso");

  assert.equal(normalizarEmailEntrante({ subject: "sin remitente" }), null);
});

test("detecta respuestas automáticas y rebotes", () => {
  const auto = (b: object) => normalizarEmailEntrante({ from: "a@b.com", subject: "Hola", text: "x", ...b })!.automatico;
  assert.equal(auto({}), false);
  assert.equal(auto({ subject: "Respuesta automática: Piso en Ruzafa" }), true);
  assert.equal(auto({ subject: "Out of Office: Re: tu consulta" }), true);
  assert.equal(auto({ Headers: [{ Name: "Auto-Submitted", Value: "auto-replied" }] }), true);
  assert.equal(auto({ headers: { precedence: "bulk" } }), true);
  assert.equal(auto({ from: "MAILER-DAEMON@mx.example.com" }), true);
  assert.equal(auto({ from: "noreply@idealista.com" }), true);
});

test("quita las citas del hilo, también de Outlook, y deja el texto si todo es cita", () => {
  assert.equal(quitarCitas("Perfecto, gracias\n\nOn Mon, Dec 14, 2026 at 10:00 AM Brisa wrote:\n> hola"), "Perfecto, gracias");
  assert.equal(quitarCitas("Sí, a las 17:00\r\n________________________________\r\nDe: Brisa\r\nEnviado: lunes"), "Sí, a las 17:00");
  assert.equal(quitarCitas("Sí\n-----Mensaje original-----\nDe: x"), "Sí");
  assert.equal(quitarCitas("> solo cita"), "> solo cita");
  assert.equal(htmlATexto("<style>p{}</style>a&nbsp;&amp;&nbsp;b<br>c"), "a & b\nc");
  assert.deepEqual(leerDireccion("Laura <LAURA@x.com>"), { email: "laura@x.com", nombre: "Laura" });
});

test("webhook: lead de portal reenviado, respuesta automática ignorada y email normal", async (tc) => {
  const t = await montar(tc, [[{ texto: "¡Hola Laura! Soy Lucía, asistente automática." }], [{ texto: "Hola Carlos, sí admitimos mascotas pequeñas." }]]);
  const ag = await t.agencias.porId(t.demo.id);
  const url = `${t.base}/webhooks/email/${ag!.emailToken}`;
  const enviar = (cuerpo: object) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });

  // La agencia reenvía a mano el aviso de Idealista: el remitente es ella, el lead va en el cuerpo
  const portal = emailDePortalDeEjemplo({ portal: "idealista", ref: "BM-101", nombre: "Laura Gómez", email: "laura@x.com", telefono: "612345678", mensaje: "¿Sigue disponible?", titulo: "Piso" });
  assert.equal((await enviar({ From: "oficina@brisa.es", Subject: `Fwd: ${portal.asunto}`, TextBody: `Mira esto\n\n---------- Forwarded message ---------\nFrom: Idealista <noreply@idealista.com>\n\n${portal.texto}` })).status, 202);
  await t.motor.esperar();
  let leads = await t.repo.leads();
  assert.equal(leads.length, 1);
  assert.equal(leads[0].email, "laura@x.com");

  // Un contestador automático no se responde
  const r = await enviar({ from: "laura@x.com", subject: "Respuesta automática: Re: tu consulta", text: "Estoy de vacaciones" });
  assert.deepEqual(await r.json(), { ignorado: "respuesta automática" });

  // Mailgun (formulario)
  const form = new URLSearchParams({ sender: "carlos@y.es", from: "Carlos <carlos@y.es>", subject: "Mascotas", "body-plain": "¿Admitís perros pequeños?" });
  assert.equal((await fetch(url, { method: "POST", body: form })).status, 202);
  await t.motor.esperar();
  leads = await t.repo.leads();
  const carlos = leads.find((l) => l.email === "carlos@y.es")!;
  assert.equal(carlos.nombre, "Carlos");
  assert.deepEqual(carlos.mensajes.map((m) => m.de), ["lead", "agente"]);
  assert.equal(t.modelo.consumidos(), 2);
});
