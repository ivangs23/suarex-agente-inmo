import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { montar } from "./montaje.js";
import { entorno } from "../src/config.js";
import { mensajesSociales, trocearTexto } from "../src/canales.js";

type T = Awaited<ReturnType<typeof montar>>;

const PAGINA = "100200300400";
const IG = "17841400000000001";
const TOKEN_PAGINA = "EAAP-token-de-pagina";
const TOKEN_CORTO = "EAAC-token-corto";
const TOKEN_LARGO = "EAAL-token-largo";

/** Simula la Graph API de Meta (páginas, suscripción, envío y perfiles) sin salir a internet. */
function simularMeta(tc: import("node:test").TestContext, o: { paginas?: any[]; secreto?: string } = {}) {
  const original = globalThis.fetch;
  const llamadas: { metodo: string; ruta: string; cuerpo: any; auth: string | null }[] = [];
  const paginas = o.paginas ?? [{ id: PAGINA, name: "Brisa Inmobiliaria", access_token: TOKEN_PAGINA, instagram_business_account: { id: IG, username: "brisa.inmo" } }];
  let n = 0;
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = new URL(String(url));
    if (u.hostname === "scontent.xx.fbcdn.net") return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), { headers: { "content-type": "image/jpeg" } });
    if (u.hostname !== "graph.facebook.com") return original(url, init);
    const ruta = u.pathname.replace(/^\/v[\d.]+\//, "");
    const metodo = init?.method ?? "GET";
    const cuerpo = init?.body ? JSON.parse(init.body) : undefined;
    const auth = new Headers(init?.headers).get("authorization");
    llamadas.push({ metodo, ruta: ruta + u.search, cuerpo, auth });
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status });
    if (ruta === "oauth/access_token") {
      return u.searchParams.get("fb_exchange_token") === TOKEN_CORTO ? json({ access_token: TOKEN_LARGO }) : json({ error: { message: "Invalid OAuth access token" } }, 400);
    }
    if (ruta === "me/accounts") return auth === `Bearer ${TOKEN_LARGO}` ? json({ data: paginas }) : json({ error: { message: "Invalid OAuth access token" } }, 401);
    if (auth !== `Bearer ${TOKEN_PAGINA}`) return json({ error: { message: "Invalid OAuth access token" } }, 401);
    if (/^\d+\/subscribed_apps$/.test(ruta)) return json({ success: true });
    if (ruta === `${PAGINA}/messages`) return json({ recipient_id: cuerpo.recipient.id, message_id: `m_${++n}` });
    if (ruta === "psid-1") return json({ first_name: "Paula", last_name: "Gil" });
    if (ruta === "igsid-1") return json({ name: "", username: "marta.casas" });
    return json({ error: { message: `ruta no simulada: ${metodo} ${ruta}` } }, 404);
  }) as typeof fetch;
  const antes = { ...entorno.whatsapp };
  Object.assign(entorno.whatsapp, { appId: "111", appSecret: o.secreto ?? "" });
  tc.after(() => {
    globalThis.fetch = original;
    Object.assign(entorno.whatsapp, antes);
  });
  return { llamadas, envios: () => llamadas.filter((l) => l.ruta === `${PAGINA}/messages`) };
}

async function conectar(t: T) {
  await t.agencias.guardarPaginaMeta(t.demo.id, { paginaId: PAGINA, nombre: "Brisa Inmobiliaria", token: TOKEN_PAGINA, instagramId: IG, instagramUsuario: "brisa.inmo" });
}

function payloadInstagram(texto: string, mid = "ig-mid-1", extra: object = {}) {
  return { object: "instagram", entry: [{ id: IG, time: 1, messaging: [{ sender: { id: "igsid-1" }, recipient: { id: IG }, timestamp: 1, message: { mid, text: texto, ...extra } }] }] };
}

async function webhook(t: T, payload: object, ruta = "/webhooks/meta", secreto?: string) {
  const cuerpo = JSON.stringify(payload);
  const firma = secreto ? "sha256=" + crypto.createHmac("sha256", secreto).update(cuerpo).digest("hex") : undefined;
  const r = await fetch(t.base + ruta, { method: "POST", headers: { "Content-Type": "application/json", ...(firma ? { "X-Hub-Signature-256": firma } : {}) }, body: cuerpo });
  await new Promise((res) => setTimeout(res, 100));
  await t.motor.esperar();
  return r.status;
}

test("redes: se leen los mensajes de Messenger e Instagram y se ignoran ecos, lecturas y reacciones", () => {
  const ms = mensajesSociales({
    object: "page",
    entry: [
      {
        id: PAGINA,
        messaging: [
          { sender: { id: "psid-1" }, recipient: { id: PAGINA }, message: { mid: "a", text: "Hola" } },
          { sender: { id: PAGINA }, recipient: { id: "psid-1" }, message: { mid: "b", text: "eco", is_echo: true } },
          { sender: { id: "psid-1" }, recipient: { id: PAGINA }, read: { watermark: 1 } },
          { sender: { id: "psid-1" }, recipient: { id: PAGINA }, reaction: { reaction: "love", mid: "a" } },
          { sender: { id: "psid-1" }, recipient: { id: PAGINA }, message: { mid: "c", attachments: [{ type: "image", payload: { url: "https://scontent.xx.fbcdn.net/f.jpg" } }] } },
          { sender: { id: "psid-1" }, recipient: { id: PAGINA }, postback: { mid: "d", title: "Empezar", payload: "GET_STARTED" } },
        ],
      },
    ],
  });
  assert.deepEqual(ms.map((m) => [m.canal, m.remitenteId, m.texto, m.idMeta]), [
    ["messenger", "psid-1", "Hola", "a"],
    ["messenger", "psid-1", "[El contacto ha enviado una foto]", "c"],
    ["messenger", "psid-1", "Empezar", "d"],
  ]);
  assert.equal(ms[1].archivo?.url, "https://scontent.xx.fbcdn.net/f.jpg");
  const ig = mensajesSociales(payloadInstagram("¿Sigue disponible?"));
  assert.deepEqual(ig.map((m) => [m.canal, m.destinoId, m.texto]), [["instagram", IG, "¿Sigue disponible?"]]);
  assert.deepEqual(mensajesSociales({ object: "whatsapp_business_account", entry: [] }), []);
});

test("redes: los textos largos se parten en trozos que Instagram acepta", () => {
  const largo = Array.from({ length: 30 }, (_, i) => `Frase número ${i} con algo de texto para alargar.`).join(" ");
  const trozos = trocearTexto(largo, 1000);
  assert.ok(trozos.length >= 2);
  assert.ok(trozos.every((t) => t.length <= 1000));
  assert.equal(trozos.join(" "), largo);
});

test("redes: conectar la página guarda el token cifrado, suscribe la app y pide elegir si hay varias páginas", async (tc) => {
  const t = await montar(tc);
  const otra = { id: "999888777666", name: "Otra página", access_token: TOKEN_PAGINA };
  const meta = simularMeta(tc, { secreto: "secreto", paginas: [{ id: PAGINA, name: "Brisa Inmobiliaria", access_token: TOKEN_PAGINA, instagram_business_account: { id: IG, username: "brisa.inmo" } }, otra] });

  const conf = await t.pedir("GET", t.A + "/meta-social");
  assert.equal(conf.json.disponible, true);
  assert.ok(conf.json.permisos.includes("instagram_manage_messages"));
  assert.equal(conf.json.appSecret, undefined, "el secreto no sale al navegador");

  const malo = await t.pedir("POST", t.A + "/meta-social", { token: "otro" });
  assert.equal(malo.status, 400);

  const elegir = await t.pedir("POST", t.A + "/meta-social", { token: TOKEN_CORTO });
  assert.equal(elegir.status, 200);
  assert.deepEqual(elegir.json.elegir.map((p: any) => [p.id, p.instagram]), [[PAGINA, "brisa.inmo"], ["999888777666", null]]);
  assert.doesNotMatch(JSON.stringify(elegir.json), /EAAP/, "los tokens de las páginas no salen al navegador");

  const r = await t.pedir("POST", t.A + "/meta-social", { token: TOKEN_CORTO, paginaId: PAGINA });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([r.json.pagina, r.json.instagram], ["Brisa Inmobiliaria", "brisa.inmo"]);
  assert.ok(meta.llamadas.some((l) => l.metodo === "POST" && l.ruta.startsWith(`${PAGINA}/subscribed_apps`) && l.ruta.includes("messages")));

  const [fila] = await t.db.query("select meta_pagina_credenciales, instagram_id from agencias where id = $1", [t.demo.id]);
  assert.equal(fila.instagram_id, IG);
  assert.doesNotMatch(fila.meta_pagina_credenciales, /EAAP/, "el token se guarda cifrado");
  const integ = await t.pedir("GET", t.A + "/config");
  assert.equal(integ.json.integraciones.metaPagina.instagramUsuario, "brisa.inmo");
  assert.doesNotMatch(JSON.stringify(integ.json), /EAAP/);

  // Otra agencia no puede conectar la misma página
  const norte = await t.agencias.crear({ nombre: "Norte" });
  const choque = await t.pedir("POST", `/api/agencias/${norte.id}/meta-social`, { token: TOKEN_CORTO, paginaId: PAGINA }, (await t.entrar("yo@suarex.es"))!);
  assert.equal(choque.status, 409);

  const fuera = await t.pedir("DELETE", t.A + "/meta-social", {});
  assert.equal(fuera.status, 200);
  assert.ok(meta.llamadas.some((l) => l.metodo === "DELETE" && l.ruta === `${PAGINA}/subscribed_apps`));
  assert.equal((await t.agencias.porId(t.demo.id))!.metaPagina, null);
});

test("redes: un mensaje de Instagram entra en Conversaciones y el asistente contesta por Instagram", async (tc) => {
  const t = await montar(tc, [[{ texto: "¡Hola Marta! Sí, sigue disponible. *¿Quieres verlo?*" }]]);
  const meta = simularMeta(tc);
  await conectar(t);

  assert.equal(await webhook(t, payloadInstagram("Hola, ¿sigue disponible el piso?")), 200);
  // Meta reintenta: el mismo mensaje no se contesta dos veces
  await webhook(t, payloadInstagram("Hola, ¿sigue disponible el piso?"));

  const [lead] = await t.repo.leads();
  assert.equal(lead.canal, "instagram");
  assert.equal(lead.instagramId, "igsid-1");
  assert.equal(lead.nombre, "@marta.casas", "el nombre se pide a Meta");
  assert.match(JSON.stringify(t.modelo.peticiones[0].messages.at(-1)), /Canal: instagram/);
  const envios = meta.envios();
  assert.equal(envios.length, 1);
  assert.deepEqual(envios[0].cuerpo.recipient, { id: "igsid-1" });
  assert.equal(envios[0].cuerpo.messaging_type, "RESPONSE");
  assert.equal(envios[0].cuerpo.message.text, "¡Hola Marta! Sí, sigue disponible. ¿Quieres verlo?", "sin asteriscos: Instagram no tiene negrita");
  const salida = (await t.repo.lead(lead.id))!.mensajes.find((m) => m.de === "agente")!;
  assert.equal(salida.canal, "instagram");
  const [guardado] = await t.db.query("select id_externo from mensajes where lead_id = $1 and de = 'agente'", [lead.id]);
  assert.equal(guardado.id_externo, "m_1", "se guarda el id de Meta del mensaje enviado");
  assert.equal((await t.repo.leads()).length, 1);
});

test("redes: Messenger por la URL de WhatsApp, con firma, y fotos que manda el cliente", async (tc) => {
  const t = await montar(tc, [[{ texto: "Gracias por la foto." }]]);
  const meta = simularMeta(tc, { secreto: "secreto-app" });
  await conectar(t);
  const payload = { object: "page", entry: [{ id: PAGINA, messaging: [{ sender: { id: "psid-1" }, recipient: { id: PAGINA }, message: { mid: "fb-1", text: "Mira mi casa", attachments: [{ type: "image", payload: { url: "https://scontent.xx.fbcdn.net/casa.jpg" } }] } }] }] };

  assert.equal(await webhook(t, payload, "/webhooks/whatsapp"), 401, "sin firma no entra");
  assert.equal(await webhook(t, payload, "/webhooks/whatsapp", "secreto-app"), 200);

  const [lead] = await t.repo.leads();
  assert.deepEqual([lead.canal, lead.messengerId, lead.nombre], ["messenger", "psid-1", "Paula Gil"]);
  const entrada = lead.mensajes.find((m) => m.de === "lead")!;
  assert.equal(entrada.texto, "Mira mi casa");
  assert.equal((entrada.adjuntos![0] as any).mime, "image/jpeg");
  assert.match(JSON.stringify(t.modelo.peticiones[0].messages.at(-1)), /"type":"image"/, "el asistente ve la foto");
  assert.equal(meta.envios()[0].cuerpo.message.text, "Gracias por la foto.");
});

test("redes: pasadas 24 h no se contesta por Instagram y el panel lo indica", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola, te cuento." }]]);
  const meta = simularMeta(tc);
  await conectar(t);
  await webhook(t, payloadInstagram("Hola"));
  const [lead] = await t.repo.leads();
  assert.equal(meta.envios().length, 1);

  await t.post(t.A + `/leads/${lead.id}/pasar-a-persona`, {});
  t.mover(25 * 3_600_000);
  const ficha = await t.pedir("GET", t.A + `/leads/${lead.id}`);
  assert.equal(ficha.json.ventanaCerrada, true);
  assert.equal(ficha.json.fueraDeVentana, false, "no hay plantillas que ofrecer");
  const r = await t.pedir("POST", t.A + `/leads/${lead.id}/responder`, { texto: "¿Seguimos?" });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /24 h.*Instagram/);
  assert.equal(meta.envios().length, 1, "no se envía nada");
});

test("redes: en el plan Esencial el asistente deja la respuesta sugerida y no contesta solo", async (tc) => {
  const t = await montar(tc, [[{ texto: "Hola Marta, sí, sigue disponible." }]]);
  const meta = simularMeta(tc);
  await conectar(t);
  await t.agencias.cambiarPlan(t.demo.id, { plan: "esencial" });
  await webhook(t, payloadInstagram("¿Sigue disponible?"));

  const [lead] = await t.repo.leads();
  assert.equal(lead.canal, "instagram");
  assert.equal(lead.borrador, "Hola Marta, sí, sigue disponible.");
  assert.equal(meta.envios().length, 0, "no sale nada hasta que el equipo lo envía");
  assert.match(JSON.stringify(t.modelo.peticiones[0].messages.at(-1)), /por Instagram/);

  await t.post(t.A + `/leads/${lead.id}/responder`, { texto: "Hola Marta, sí, sigue disponible." });
  assert.equal(meta.envios().length, 1);
  assert.equal(meta.envios()[0].cuerpo.recipient.id, "igsid-1");
});

test("redes: en la demo se simula un mensaje de Instagram y la política de privacidad nombra los canales", async (tc) => {
  const t = await montar(tc, [[{ texto: "¡Hola!" }]]);
  const { leadId } = await t.post(t.A + "/sim/social", { canal: "instagram", nombre: "Paula", texto: "Hola" });
  await t.motor.esperar();
  const lead = (await t.repo.lead(leadId))!;
  assert.equal(lead.canal, "instagram");
  assert.equal(lead.mensajes.at(-1)!.texto, "¡Hola!");

  await conectar(t);
  const r = await fetch(`${t.base}/privacidad/${t.demo.slug}`);
  const html = await r.text();
  assert.match(html, /Messenger de Facebook/);
  assert.match(html, /Messenger e Instagram/);
});
