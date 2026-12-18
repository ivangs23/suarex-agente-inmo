import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import type { ClienteBuzon } from "../src/buzon.js";

test("incidencias: la agencia consulta a SuarEx, SuarEx responde y cada uno ve lo suyo", async (tc) => {
  const t = await montar(tc);
  const para = (email: string) => t.correos.filter((c) => c.para.includes(email));

  // Datos incompletos
  assert.equal((await t.pedir("POST", t.A + "/incidencias", { tipo: "fallo", titulo: "", texto: "x" })).status, 400);

  // El admin de la agencia abre una incidencia desde el panel
  const inc = await t.post(t.A + "/incidencias", {
    tipo: "fallo",
    titulo: "No llegan los avisos de Idealista",
    texto: "Desde ayer no entra ningún contacto de Idealista.",
    contexto: { pantalla: "Conversaciones", errores: ["TypeError: x is undefined"] },
  });
  assert.equal(inc.estado, "abierta");
  assert.equal(inc.autor, "Admin Brisa");
  assert.equal(inc.contexto.pantalla, "Conversaciones");
  assert.equal(inc.contexto.whatsapp, false, "la app añade el estado de las integraciones");
  const aviso = para("yo@suarex.es").at(-1)!;
  assert.match(aviso.asunto, /\[Fallo\] Inmobiliaria Brisa Mediterránea: No llegan los avisos de Idealista/);
  assert.match(aviso.texto, /\/admin#incidencia=/);

  // Otra agencia no la ve
  const otra = await t.agencias.crear({ nombre: "Otra", slug: "otra", modoDemo: false, config: (await t.agencias.porId(t.demo.id))!.config });
  await t.usuarios.crear({ email: "admin@otra.es", nombre: "Admin Otra", contrasena: "contrasena-larga-1", rol: "admin", agenciaId: otra.id });
  const cookieOtra = (await t.entrar("admin@otra.es"))!;
  assert.equal((await t.pedir("GET", `/api/agencias/${otra.id}/incidencias`, undefined, cookieOtra)).json.length, 0);
  assert.equal((await t.pedir("GET", `/api/agencias/${otra.id}/incidencias/${inc.id}`, undefined, cookieOtra)).status, 404);
  assert.equal((await t.pedir("GET", "/api/admin/incidencias", undefined, cookieOtra)).status, 404, "solo SuarEx ve todas (para los demás no existe)");

  // SuarEx la ve y responde; a la agencia le llega por email y pasa a «en curso»
  const sa = (await t.entrar("yo@suarex.es"))!;
  const todas = (await t.pedir("GET", "/api/admin/incidencias?estado=pendientes", undefined, sa)).json;
  assert.equal(todas.length, 1);
  assert.equal(todas[0].agenciaNombre, "Inmobiliaria Brisa Mediterránea");
  assert.equal(todas[0].ultimoDe, "agencia");
  const resp = (await t.pedir("POST", `/api/admin/incidencias/${inc.id}/respuesta`, { texto: "Lo miro ahora mismo." }, sa)).json;
  assert.equal(resp.estado, "en_curso");
  assert.equal(resp.ultimoDe, "suarex");
  assert.match(para("admin@brisa.es").at(-1)!.texto, /Lo miro ahora mismo\./);

  // La agencia contesta; SuarEx la resuelve; si la agencia vuelve a escribir, se reabre
  await t.post(t.A + `/incidencias/${inc.id}/mensajes`, { texto: "Gracias, ya ha entrado uno." });
  assert.match(para("yo@suarex.es").at(-1)!.texto, /Gracias, ya ha entrado uno\./);
  await t.pedir("POST", `/api/admin/incidencias/${inc.id}/respuesta`, { texto: "Era el filtro del correo. Resuelto.", estado: "resuelta" }, sa);
  assert.equal((await t.pedir("GET", t.A + `/incidencias/${inc.id}`)).json.estado, "resuelta");
  const reabierta = await t.post(t.A + `/incidencias/${inc.id}/mensajes`, { texto: "Ha vuelto a pasar." });
  assert.equal(reabierta.estado, "abierta");
  assert.deepEqual(reabierta.mensajes.map((m: any) => m.de), ["agencia", "suarex", "agencia", "suarex", "agencia"]);
  assert.equal((await t.pedir("PUT", `/api/admin/incidencias/${inc.id}/estado`, { estado: "cerrada" }, sa)).status, 400);
  assert.equal((await t.pedir("PUT", `/api/admin/incidencias/${inc.id}/estado`, { estado: "resuelta" }, sa)).json.estado, "resuelta");

  // Por Telegram del equipo: /incidencia
  const admin = (await t.usuarios.deAgencia(t.demo.id)).find((u) => u.email === "admin@brisa.es")!;
  const r1 = await t.motor.recibirTelegramEquipo(t.demo.id, admin, { chatId: "77", texto: "/incidencia", crudo: "/incidencia" });
  assert.match(r1, /Escríbelo así/);
  const r2 = await t.motor.recibirTelegramEquipo(t.demo.id, admin, { chatId: "77", texto: "x", crudo: "/incidencia Duda: ¿cómo cambio el horario de visitas?" });
  assert.match(r2, /He abierto la incidencia/);
  const tg = (await t.pedir("GET", t.A + "/incidencias")).json.find((i: any) => i.contexto.origen === "telegram");
  assert.equal(tg.tipo, "duda");
  assert.equal(tg.autor, "Admin Brisa");
});

test("incidencias automáticas: un fallo abre una sola, avisa a SuarEx y se cierra sola al arreglarse", async (tc) => {
  let fallar = true;
  const imap: ClienteBuzon = {
    async probar() {},
    async leer(_c, desde) {
      if (fallar) throw new Error("El servidor no acepta el email o la contraseña.");
      return { posicion: desde ?? { uidValidity: "1", ultimoUid: 1 }, correos: [] };
    },
  };
  const t = await montar(tc, [], { imap });
  const sa = (await t.entrar("yo@suarex.es"))!;
  await t.pedir("PUT", t.A + "/buzon", { usuario: "agencia@gmail.com", contrasena: "abcd" });

  // Falla tres veces: una sola incidencia y un solo email a SuarEx
  for (let i = 0; i < 2; i++) {
    t.mover(3 * 60_000);
    await t.motor.seguimientosTodas();
  }
  let lista = (await t.pedir("GET", "/api/admin/incidencias?estado=pendientes", undefined, sa)).json;
  assert.equal(lista.length, 1);
  assert.equal(lista[0].tipo, "automatica");
  assert.equal(lista[0].titulo, "El buzón de la agencia no se puede leer");
  assert.equal(lista[0].ultimoDe, "sistema");
  assert.equal(t.correos.filter((c) => c.asunto.startsWith("[Automática]")).length, 1);
  // La agencia también la ve en su Ayuda
  assert.equal((await t.pedir("GET", t.A + "/incidencias")).json.length, 1);

  // Vuelve a funcionar: se cierra sola
  fallar = false;
  t.mover(3 * 60_000);
  await t.motor.seguimientosTodas();
  lista = (await t.pedir("GET", "/api/admin/incidencias?estado=pendientes", undefined, sa)).json;
  assert.equal(lista.length, 0);
  const cerrada = (await t.pedir("GET", "/api/admin/incidencias?estado=resuelta", undefined, sa)).json[0];
  const detalle = (await t.pedir("GET", `/api/admin/incidencias/${cerrada.id}`, undefined, sa)).json;
  assert.match(detalle.mensajes.at(-1).texto, /resuelto solo/);

  // Si vuelve a fallar, se abre otra nueva
  fallar = true;
  t.mover(3 * 60_000);
  await t.motor.seguimientosTodas();
  assert.equal((await t.pedir("GET", "/api/admin/incidencias?estado=pendientes", undefined, sa)).json.length, 1);
});
