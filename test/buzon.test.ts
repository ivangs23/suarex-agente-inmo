import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { leerMensaje, type ClienteBuzon, type CredencialesBuzon, type PosicionBuzon } from "../src/buzon.js";
import { emailDePortalDeEjemplo } from "../src/portal.js";
import type { EmailEntrante } from "../src/emailEntrante.js";

const crudo = (d: { de: string; asunto: string; cuerpo: string; cabeceras?: string }) =>
  `From: ${d.de}\r\nTo: agencia@gmail.com\r\nSubject: ${d.asunto}\r\nMessage-ID: <${Math.random()}@x>\r\n${d.cabeceras ?? ""}Content-Type: text/plain; charset=utf-8\r\n\r\n${d.cuerpo}\r\n`;

/** Servidor IMAP falso: una carpeta con UIDs crecientes. */
function imapFalso() {
  const buzon: { uid: number; e: EmailEntrante }[] = [];
  let uid = 100;
  const f = {
    contrasenaBuena: "abcdabcdabcdabcd",
    fallar: null as string | null,
    lecturas: 0,
    ultimaCred: null as CredencialesBuzon | null,
    async meter(raw: string) {
      buzon.push({ uid: ++uid, e: (await leerMensaje(raw))! });
    },
    cliente: {
      async probar(cred) {
        f.ultimaCred = cred;
        if (cred.contrasena !== f.contrasenaBuena) throw new Error("El servidor no acepta el email o la contraseña.");
      },
      async leer(cred, desde: PosicionBuzon | null, maximo) {
        f.lecturas++;
        if (f.fallar) throw new Error(f.fallar);
        if (!desde) return { posicion: { uidValidity: "1", ultimoUid: uid }, correos: [] };
        const nuevos = buzon.filter((m) => m.uid > desde.ultimoUid).slice(0, maximo);
        return { posicion: { uidValidity: "1", ultimoUid: nuevos.at(-1)?.uid ?? desde.ultimoUid }, correos: nuevos.map((m) => m.e) };
      },
    } as ClienteBuzon,
  };
  return f;
}

test("buzón IMAP: avisos de portales y respuestas de clientes; el resto del correo no se contesta", async (tc) => {
  const imap = imapFalso();
  const guion: Parameters<typeof montar>[1] = [[{ texto: "Hola Lucía, gracias por tu interés en el piso de Ruzafa." }], [{ texto: "Perfecto, te propongo el jueves." }]];
  await imap.meter(crudo({ de: "avisos@idealista.com", asunto: "Antiguo", cuerpo: "Correo de antes de conectar" }));
  const t = await montar(tc, guion, { imap: imap.cliente });

  // Contraseña mala: no se guarda
  const mala = await t.pedir("PUT", t.A + "/buzon", { usuario: "agencia@gmail.com", contrasena: "otra" });
  assert.equal(mala.status, 400);
  assert.match(mala.json.error, /contraseña/);
  assert.equal((await t.pedir("GET", t.A + "/config")).json.integraciones.buzon, null);

  // Buena (Google la enseña con espacios); Gmail se rellena solo
  const r = await t.pedir("PUT", t.A + "/buzon", { usuario: "Agencia@gmail.com", contrasena: "abcd abcd abcd abcd" });
  assert.equal(r.status, 200);
  assert.equal(imap.ultimaCred!.host, "imap.gmail.com");
  assert.equal(imap.ultimaCred!.contrasena, "abcdabcdabcdabcd");
  const integ = (await t.pedir("GET", t.A + "/config")).json.integraciones;
  assert.equal(integ.buzon.usuario, "agencia@gmail.com");
  assert.equal(integ.buzon.error, null);
  assert.equal(JSON.stringify(integ).includes("abcdabcd"), false, "la contraseña nunca vuelve al panel");

  // Llegan: un aviso de portal, un proveedor, un boletín y un correo de la propia agencia
  const aviso = emailDePortalDeEjemplo({ portal: "idealista", ref: "BM-101", nombre: "Lucía Pérez", email: "lucia@example.com", mensaje: "¿Se puede visitar esta semana?" });
  await imap.meter(crudo({ de: "Idealista <avisos@idealista.com>", asunto: aviso.asunto, cuerpo: aviso.texto }));
  await imap.meter(crudo({ de: "Fontanería Paco <paco@example.com>", asunto: "Presupuesto", cuerpo: "Te paso el presupuesto del baño." }));
  await imap.meter(crudo({ de: "news@tienda.example", asunto: "Ofertas", cuerpo: "Rebajas", cabeceras: "Precedence: bulk\r\n" }));
  await imap.meter(crudo({ de: "agencia@gmail.com", asunto: "Nota", cuerpo: "Recordatorio para mí" }));

  const rev = await t.post(t.A + "/buzon/revisar", {});
  assert.deepEqual(rev, { portal: 1, cliente: 0, ignorado: 3 });
  await t.motor.esperar();
  const leads = await t.repo.leads();
  assert.equal(leads.length, 1, "solo el del portal; el correo de antes de conectar y el del proveedor no");
  assert.equal(leads[0].email, "lucia@example.com");
  const enviado = t.correos.find((c) => c.para === "lucia@example.com")!;
  assert.ok(enviado);
  assert.equal(enviado.responderA, "agencia@gmail.com", "la respuesta del cliente vuelve al buzón de la agencia");

  // Lucía contesta desde su correo: se sigue la conversación, sin el hilo citado
  await imap.meter(crudo({ de: "Lucía <lucia@example.com>", asunto: "Re: " + enviado.asunto, cuerpo: "El jueves por la tarde me va bien.\r\n\r\nEl lun, 14 dic 2026 escribió:\r\n> Hola Lucía" }));
  t.mover(60_000);
  await t.motor.seguimientosTodas();
  assert.equal(imap.lecturas, 2, "como mucho cada 2 minutos");
  t.mover(120_000);
  await t.motor.seguimientosTodas();
  await t.motor.esperar();
  assert.equal(imap.lecturas, 3);
  const mensajes = (await t.repo.lead(leads[0].id))!.mensajes;
  const ultimoDelCliente = mensajes.filter((m) => m.de === "lead").at(-1)!;
  assert.equal(ultimoDelCliente.texto, "El jueves por la tarde me va bien.");
  assert.equal(t.modelo.consumidos(), 2);
  assert.equal((await t.repo.leads()).length, 1);

  // Un fallo del servidor se ve en el panel
  imap.fallar = "El servidor no acepta el email o la contraseña.";
  assert.equal((await t.pedir("POST", t.A + "/buzon/revisar", {})).status, 400);
  assert.match((await t.pedir("GET", t.A + "/config")).json.integraciones.buzon.error, /no acepta/);

  // Desconectar
  assert.equal((await t.pedir("DELETE", t.A + "/buzon", {})).status, 200);
  assert.equal((await t.pedir("GET", t.A + "/config")).json.integraciones.buzon, null);
  assert.equal((await t.pedir("POST", t.A + "/buzon/revisar", {})).status, 400);
});

test("buzón IMAP: lee correos reales (HTML, nombres con acentos, respuestas automáticas)", async () => {
  const html = await leerMensaje(
    "From: =?UTF-8?Q?Jos=C3=A9_Mar=C3=ADa?= <jm@example.com>\r\nSubject: =?UTF-8?Q?Informaci=C3=B3n?=\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hola,<br>¿sigue disponible?</p>\r\n",
  );
  assert.equal(html!.de, "jm@example.com");
  assert.equal(html!.nombre, "José María");
  assert.equal(html!.asunto, "Información");
  assert.match(html!.texto, /sigue disponible/);
  assert.equal(html!.automatico, false);
  const auto = await leerMensaje(crudo({ de: "x@example.com", asunto: "Fuera de la oficina", cuerpo: "Vuelvo el lunes", cabeceras: "Auto-Submitted: auto-replied\r\n" }));
  assert.equal(auto!.automatico, true);
});
