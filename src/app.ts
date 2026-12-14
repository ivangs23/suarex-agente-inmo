import express from "express";
import path from "node:path";
import { cargarAgencia, cargarInmuebles, entorno } from "./config.js";
import { Store, type Lead } from "./store.js";
import { Agente, llamadaReal, type LlamadaModelo } from "./agente.js";
import { Motor } from "./motor.js";
import type { Contexto } from "./herramientas.js";
import * as canales from "./canales.js";
import { emailDePortalDeEjemplo, esEmailDePortal, leerEmailPortal } from "./portal.js";

export function crearApp(opciones: { store?: Store; llamar?: LlamadaModelo; ahora?: () => Date; agruparMs?: number } = {}) {
  const agencia = cargarAgencia();
  const inmuebles = cargarInmuebles();
  const store = opciones.store ?? new Store(entorno.dbPath);
  const ctx: Contexto = {
    agencia,
    inmuebles,
    store,
    ahora: opciones.ahora ?? (() => new Date()),
    alNotificar: (evento, datos) => canales.notificarCrm(evento, datos),
  };
  store.reloj = ctx.ahora;
  const agente = new Agente(ctx, opciones.llamar ?? llamadaReal());
  const motor = new Motor(ctx, agente, { agruparMs: opciones.agruparMs ?? entorno.agruparMs });

  const app = express();
  app.disable("x-powered-by");

  // Webhook de WhatsApp: necesita el cuerpo crudo para comprobar la firma
  app.get("/webhooks/whatsapp", (req, res) => {
    if (req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === entorno.whatsapp.verifyToken && entorno.whatsapp.verifyToken) {
      res.send(String(req.query["hub.challenge"] ?? ""));
    } else res.sendStatus(403);
  });
  app.post("/webhooks/whatsapp", express.raw({ type: "application/json", limit: "1mb" }), (req, res) => {
    if (!canales.firmaWhatsAppValida(req.body as Buffer, req.header("x-hub-signature-256"))) return res.sendStatus(401);
    res.sendStatus(200); // Meta espera respuesta rápida; el trabajo sigue en segundo plano
    const payload = JSON.parse((req.body as Buffer).toString("utf8"));
    for (const m of canales.mensajesWhatsApp(payload)) motor.recibirWhatsApp(m);
  });

  app.use(express.json({ limit: "1mb" }));

  // Email entrante desde el proveedor (Postmark, Mailgun, CloudMailin...) adaptado a {from, fromName, subject, text}
  app.post("/webhooks/email", async (req, res) => {
    if (!entorno.email.tokenEntrante || req.header("x-webhook-token") !== entorno.email.tokenEntrante) return res.sendStatus(401);
    const { from, fromName, subject = "", text = "" } = req.body ?? {};
    if (!from) return res.status(400).json({ error: "Falta from" });
    res.sendStatus(202);
    entradaEmail({ de: from, nombre: fromName, asunto: subject, texto: text });
  });

  function entradaEmail(e: { de: string; nombre?: string; asunto: string; texto: string }) {
    if (esEmailDePortal(e.asunto, e.texto)) {
      const lead = leerEmailPortal(e.asunto, e.texto, e.de);
      return motor.recibirLeadPortal(lead, { asunto: e.asunto, texto: e.texto });
    }
    return motor.recibirEmail(e);
  }

  // Protección opcional de la demo con usuario y contraseña
  if (process.env.DEMO_PASSWORD) {
    app.use((req, res, next) => {
      const [tipo, cred] = (req.header("authorization") ?? "").split(" ");
      const ok = tipo === "Basic" && Buffer.from(cred ?? "", "base64").toString().split(":")[1] === process.env.DEMO_PASSWORD;
      if (ok) return next();
      res.set("WWW-Authenticate", 'Basic realm="demo"').sendStatus(401);
    });
  }

  app.use(express.static(path.join(process.cwd(), "public")));

  const sinHistorial = ({ historial, ...l }: Lead) => l;

  app.get("/api/estado", (_req, res) => {
    res.json({
      agencia: { nombre: agencia.nombre, ciudad: agencia.ciudad, asistente: agencia.asistente.nombre, comerciales: agencia.comerciales, zonaHoraria: agencia.horarioVisitas.zonaHoraria },
      inmuebles,
      leads: store.leads().map(sinHistorial),
      visitas: store.visitas(),
      avisos: store.avisos().slice(0, 50),
      metricas: metricas(store.leads(), store.visitas().length),
      modo: { whatsappReal: entorno.whatsapp.activo, emailReal: entorno.email.activo, modelo: entorno.modelo },
    });
  });

  app.get("/api/eventos", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
    const enviar = (e: { evento: string }) => res.write(`data: ${JSON.stringify({ evento: e.evento })}\n\n`);
    store.on("cambio", enviar);
    const latido = setInterval(() => res.write(": ok\n\n"), 25_000);
    req.on("close", () => {
      store.off("cambio", enviar);
      clearInterval(latido);
    });
  });

  // ----- Simulador -----
  app.post("/api/sim/whatsapp", (req, res) => {
    const { telefono, nombre, texto } = req.body ?? {};
    if (!telefono || !texto) return res.status(400).json({ error: "Faltan teléfono o texto" });
    const lead = motor.recibirWhatsApp({ telefono, nombre, texto });
    res.json({ leadId: lead.id });
  });

  app.post("/api/sim/email", async (req, res) => {
    const { de, nombre, asunto = "Consulta", texto } = req.body ?? {};
    if (!de || !texto) return res.status(400).json({ error: "Faltan remitente o texto" });
    const r = await entradaEmail({ de, nombre, asunto, texto });
    res.json({ leadId: r.id });
  });

  app.post("/api/sim/portal", async (req, res) => {
    const { portal = "idealista", ref, nombre, email, telefono, mensaje = "" } = req.body ?? {};
    const inm = inmuebles.find((i) => i.ref === ref);
    const correo = emailDePortalDeEjemplo({ portal, ref, nombre, email, telefono, mensaje, titulo: inm?.titulo });
    // Se procesa igual que un email real: se detecta y se lee el formato del portal
    const lead = await entradaEmail({ de: `avisos@${portal}.example`, asunto: correo.asunto, texto: correo.texto });
    res.json({ leadId: lead.id });
  });

  app.post("/api/leads/:id/responder", async (req, res) => {
    if (!store.lead(req.params.id)) return res.sendStatus(404);
    await motor.responderComoComercial(req.params.id, String(req.body?.texto ?? ""));
    res.json({ ok: true });
  });

  app.post("/api/leads/:id/devolver", (req, res) => {
    if (!store.lead(req.params.id)) return res.sendStatus(404);
    motor.devolverAlAgente(req.params.id);
    res.json({ ok: true });
  });

  app.post("/api/demo/seguimientos", async (_req, res) => {
    const enviados = await motor.seguimientos(true);
    res.json({ enviados });
  });

  app.post("/api/demo/reiniciar", (_req, res) => {
    store.reiniciar();
    res.json({ ok: true });
  });

  return { app, motor, store };
}

export function metricas(leads: Lead[], visitas: number) {
  const tiempos = leads
    .map((l) => {
      const primero = l.mensajes.find((m) => m.de === "lead");
      const resp = l.mensajes.find((m) => (m.de === "agente" || m.de === "comercial") && primero && m.en >= primero.en);
      return primero && resp ? (Date.parse(resp.en) - Date.parse(primero.en)) / 1000 : null;
    })
    .filter((x): x is number => x !== null);
  const cualificados = leads.filter((l) => l.temperatura || ["cualificado", "visita_agendada"].includes(l.estado)).length;
  return {
    leads: leads.length,
    respuestaMediaSegundos: tiempos.length ? Math.round(tiempos.reduce((a, b) => a + b, 0) / tiempos.length) : null,
    cualificados,
    visitas,
    calientes: leads.filter((l) => l.temperatura === "caliente").length,
  };
}
