import express, { type Request, type Response, type NextFunction } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { entorno } from "./config.js";
import type { Db } from "./db/index.js";
import { Agencias } from "./agencias.js";
import { Usuarios, requiereSesion, puedeEnAgencia, ponerCookieSesion, leerCookie, COOKIE, leerFoto, esSuperadminVerificado } from "./auth.js";
import { Registro } from "./registro.js";
import { urlOtpauth } from "./dosPasos.js";
import QRCode from "qrcode";
import { puertoImapValido } from "./buzon.js";
import { ErrorDePlan, Motor, plantillasParaEquipo } from "./motor.js";
import { llamadaReal, type LlamadaModelo } from "./agente.js";
import { bus } from "./repo.js";
import * as canales from "./canales.js";
import { emailDePortalDeEjemplo, esEmailDePortal, leerEmailPortal } from "./portal.js";
import { portalDelEmail } from "./portalIA.js";
import { esquemaBusquedas, esquemaComercial, esquemaConfig, esquemaEdicionLead, esquemaInmueble, esquemaNuevoLead, esquemaPlanAgencia } from "./validacion.js";
import { PLANES, planDe, planMinimo, resumenPlan, tiene, type Funcion } from "./planes.js";
import crypto, { randomUUID } from "node:crypto";
import { normalizarEmailEntrante, firmaMailgun } from "./emailEntrante.js";
import { calendarioIcs } from "./ical.js";
import { tokenAleatorio } from "./cifrado.js";
import { paginaPrivacidad } from "./legal.js";
import { filaAComercial } from "./repo.js";
import { filasAInmuebles, inmueblesACsv } from "./importar.js";
import { convertirInmopc, esFotoInmopc } from "./importarInmopc.js";
import { normalizarTelefono } from "./repo.js";
import { esquemaOperacion, informeACsv, informeMensual } from "./informe.js";
import { metricasMes } from "./metricas.js";
import { fechaLocal, legible } from "./tiempo.js";
import { esquemaIncidencia, esquemaRespuesta } from "./incidencias.js";
import { usoDelMes } from "./consumo.js";
import { imapReal, servidorPorDefecto, type ClienteBuzon } from "./buzon.js";
import { descargarReal, franjasOcupadas, normalizarUrlCalendario, type DescargarIcs } from "./calendarioExterno.js";
import type { Lead, Rol } from "./tipos.js";
import { fichaCrm } from "./crm.js";
import { posiblesDuplicados } from "./fichaUnica.js";
import { queLeEncaja } from "./cruce.js";
import type { Inmueble, PropuestaCruce } from "./tipos.js";

type Async = (req: Request, res: Response) => Promise<unknown>;
const a = (f: Async) => (req: Request, res: Response, next: NextFunction) => f(req, res).catch(next);

export function crearApp(db: Db, opciones: { llamar?: LlamadaModelo; ahora?: () => Date; agruparMs?: number; correo?: typeof canales.enviarEmail; imap?: ClienteBuzon; descargarIcs?: DescargarIcs; descargarFoto?: (url: string) => Promise<Buffer> } = {}) {
  const agencias = new Agencias(db);
  const usuarios = new Usuarios(db);
  const reloj = opciones.ahora ?? (() => new Date());
  const motor = new Motor(db, opciones.llamar ?? llamadaReal(), {
    agruparMs: opciones.agruparMs ?? entorno.agruparMs,
    ahora: opciones.ahora ?? (() => new Date()),
    correo: opciones.correo,
    imap: opciones.imap,
    descargarIcs: opciones.descargarIcs,
  });

  const registro = new Registro(db);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  const https = entorno.urlBase.startsWith("https://");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Cross-Origin-Opener-Policy": "same-origin-allow-popups", // el alta de WhatsApp abre una ventana de Meta
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      // Solo scripts propios (y el SDK de Meta para conectar WhatsApp). Si alguna vez se colara HTML
      // de un cliente en la página, el navegador no ejecutaría nada. El panel de SuarEx y las fotos
      // ponen su propia política, aún más estricta.
      "Content-Security-Policy": CSP_PANEL,
      ...(https ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
    });
    // Nada de lo que devuelve la API se guarda en la caché del navegador ni de un proxy
    if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
    next();
  });

  /** Contador de intentos por clave en una ventana de tiempo (entrar, recuperar, códigos). */
  function limitador(maximo: number, ventanaMs: number) {
    const mapa = new Map<string, { n: number; desde: number }>();
    const vigente = (k: string, ahora: number) => {
      const x = mapa.get(k);
      return x && ahora - x.desde < ventanaMs ? x : undefined;
    };
    return {
      bloqueado: (k: string, ahora = Date.now()) => (vigente(k, ahora)?.n ?? 0) >= maximo,
      fallo(k: string, ahora = Date.now()) {
        const x = vigente(k, ahora);
        mapa.set(k, x ? { n: x.n + 1, desde: x.desde } : { n: 1, desde: ahora });
        // Limpieza: el mapa no crece sin fin con IPs o emails que ya no vuelven
        if (mapa.size > 10_000) for (const [c, v] of mapa) if (ahora - v.desde >= ventanaMs) mapa.delete(c);
        return mapa.get(k)!.n;
      },
      limpiar: (k: string) => mapa.delete(k),
    };
  }

  // ---------- Webhooks (sin sesión) ----------

  app.get("/webhooks/whatsapp", (req, res) => {
    const ok = entorno.whatsapp.verifyToken && req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === entorno.whatsapp.verifyToken;
    if (ok) res.send(String(req.query["hub.challenge"] ?? ""));
    else res.sendStatus(403);
  });

  /** Messenger (object "page") e Instagram (object "instagram"): cada mensaje va a la agencia de esa página o cuenta. */
  const webhookSocial = async (payload: any) => {
    for (const m of canales.mensajesSociales(payload)) {
      const ag = await agencias.porPaginaMeta(m.destinoId, m.canal);
      if (!ag) {
        console.warn(`[${m.canal}] ${m.destinoId} sin agencia asignada`);
        continue;
      }
      if (!(await motor.primeraVez(`${m.canal}:${m.idMeta}`))) continue; // Meta lo ha reenviado
      await motor.recibirSocial(ag.id, m);
    }
  };

  // Webhook de la app de Meta para Messenger e Instagram (se puede usar también la URL de WhatsApp)
  app.get("/webhooks/meta", (req, res) => {
    const ok = entorno.whatsapp.verifyToken && req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === entorno.whatsapp.verifyToken;
    if (ok) res.send(String(req.query["hub.challenge"] ?? ""));
    else res.sendStatus(403);
  });
  app.post("/webhooks/meta", express.raw({ type: "application/json", limit: "1mb" }), (req, res) => {
    if (!canales.firmaWhatsAppValida(req.body as Buffer, req.header("x-hub-signature-256"))) return res.sendStatus(401);
    res.sendStatus(200);
    webhookSocial(JSON.parse((req.body as Buffer).toString("utf8"))).catch((e) => console.error("[meta-social]", e));
  });

  app.post("/webhooks/whatsapp", express.raw({ type: "application/json", limit: "1mb" }), (req, res) => {
    if (!canales.firmaWhatsAppValida(req.body as Buffer, req.header("x-hub-signature-256"))) return res.sendStatus(401);
    res.sendStatus(200); // Meta espera respuesta rápida; el trabajo sigue en segundo plano
    (async () => {
      const payload = JSON.parse((req.body as Buffer).toString("utf8"));
      if (payload?.object === "page" || payload?.object === "instagram") return webhookSocial(payload);
      for (const m of canales.mensajesWhatsApp(payload)) {
        const ag = await agencias.porNumeroWhatsApp(m.phoneNumberId);
        if (!ag) {
          console.warn(`[whatsapp] número ${m.phoneNumberId} sin agencia asignada`);
          continue;
        }
        if (m.idMeta && !(await motor.primeraVez(`wa:${m.idMeta}`))) continue; // Meta lo ha reenviado
        await motor.recibirWhatsApp(ag.id, m);
      }
      // Lo que el dueño escribe desde la app del móvil (número compartido)
      for (const e of canales.ecosWhatsApp(payload)) {
        const ag = await agencias.porNumeroWhatsApp(e.phoneNumberId);
        if (ag?.whatsappModo !== "compartido") continue;
        if (e.idMeta && !(await motor.primeraVez(`wa-eco:${e.idMeta}`))) continue;
        await motor.ecoWhatsApp(ag.id, e);
      }
      // Agenda del móvil (número compartido con la app WhatsApp Business)
      for (const c of canales.contactosAgendaWhatsApp(payload)) {
        const ag = await agencias.porNumeroWhatsApp(c.phoneNumberId);
        if (ag?.whatsappModo === "compartido") await motor.repo(ag.id).contactoDeAgenda(c);
      }
      for (const e of canales.estadosWhatsApp(payload)) {
        if (e.estado !== "failed") continue;
        const ag = await agencias.porNumeroWhatsApp(e.phoneNumberId);
        if (ag) await motor.estadoWhatsApp(ag.id, e);
      }
    })().catch((e) => console.error("[whatsapp]", e));
  });

  app.use(express.json({ limit: "3mb" }));

  // Telegram: cada bot apunta a su URL secreta y Telegram repite el secreto en una cabecera
  app.post("/webhooks/telegram/:secreto", (req, res) => {
    const secreto = String(req.params.secreto);
    const cabecera = Buffer.from(String(req.header("x-telegram-bot-api-secret-token") ?? ""));
    if (cabecera.length !== Buffer.byteLength(secreto) || !crypto.timingSafeEqual(cabecera, Buffer.from(secreto))) return res.sendStatus(401);
    (async () => {
      const ag = await agencias.porSecretoTelegram(secreto);
      if (!ag) return res.sendStatus(404);
      res.sendStatus(200); // Telegram reintenta si no respondemos rápido; el trabajo sigue en segundo plano
      const m = canales.mensajeTelegram(req.body);
      const idUpdate = req.body?.update_id;
      if (m && idUpdate != null && !(await motor.primeraVez(`tg:${ag.id}:${idUpdate}`))) return; // Telegram lo ha reenviado
      if (m) await motor.recibirTelegramEntrante(ag.id, m);
    })().catch((e) => {
      console.error("[telegram]", e);
      if (!res.headersSent) res.sendStatus(500);
    });
  });

  // Email entrante: cada agencia tiene su URL secreta (o su dirección <token>@dominio en el proveedor)
  app.post(
    "/webhooks/email/:token",
    express.urlencoded({ extended: false, limit: "3mb" }), // Mailgun envía un formulario
    a(async (req, res) => {
      const ag = await agencias.porEmailToken(String(req.params.token));
      if (!ag) return res.sendStatus(404);
      // Con MAILGUN_SIGNING_KEY solo se aceptan avisos firmados por Mailgun, recientes y no repetidos
      if (entorno.email.mailgunClave) {
        const f = firmaMailgun(req.body, entorno.email.mailgunClave, reloj().getTime());
        if (!f.ok) {
          console.warn(`[email] rechazado (${f.motivo}) en la agencia ${ag.id}`);
          return res.sendStatus(401);
        }
        if (!(await motor.primeraVez(`mg:${f.token}`))) return res.status(202).json({ ignorado: "repetido" });
      }
      const e = normalizarEmailEntrante(req.body);
      if (!e) return res.status(400).json({ error: "No se reconoce el remitente del email" });
      if (!esEmailDePortal(e.asunto, e.completo) && !portalDelEmail(e)) {
        // Rebotes y respuestas automáticas no se contestan: evita bucles entre contestadores
        if (e.automatico) return res.status(202).json({ ignorado: "respuesta automática" });
        if (!e.texto) return res.status(202).json({ ignorado: "sin texto" });
      }
      res.sendStatus(202);
      motor.entradaEmail(ag.id, e).catch((x) => console.error("[email]", x));
    }),
  );

  function entradaEmail(agenciaId: string, e: { de: string; nombre?: string; asunto: string; texto: string }) {
    if (esEmailDePortal(e.asunto, e.texto)) {
      return motor.recibirLeadPortal(agenciaId, leerEmailPortal(e.asunto, e.texto, e.de), { asunto: e.asunto, texto: e.texto });
    }
    return motor.recibirEmail(agenciaId, e);
  }

  // Fotos de los inmuebles: sin sesión, para que WhatsApp y Telegram las descarguen al enviarlas.
  // El id es un UUID aleatorio: solo la conoce quien la ha recibido.
  app.get(
    "/fotos/:id.jpg",
    a(async (req, res) => {
      const id = String(req.params.id);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.sendStatus(404);
      const [f] = await db.query("select tipo, datos from fotos_inmueble where id = $1", [id]);
      if (!f) return res.sendStatus(404);
      res.set({ "Content-Type": f.tipo, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" });
      res.send(Buffer.from(f.datos));
    }),
  );

  // Calendario de cada comercial: URL secreta, sin sesión, para Google Calendar u Outlook
  app.get(
    "/calendario/:token.ics",
    a(async (req, res) => {
      const [f] = await db.query("select * from comerciales where calendario_token = $1", [String(req.params.token)]);
      if (!f) return res.sendStatus(404);
      const agencia = await agencias.porId(f.agencia_id);
      if (!agencia?.activa) return res.sendStatus(404);
      const repo = motor.repo(agencia.id);
      const desde = Date.now() - 30 * 86_400_000;
      const [visitas, leads, inmuebles] = await Promise.all([repo.visitas(), repo.leads(), repo.inmuebles()]);
      const c = filaAComercial(f);
      res.set({ "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-store" });
      res.send(
        calendarioIcs({
          nombre: `Visitas · ${c.nombre} · ${agencia.nombre}`,
          visitas: visitas.filter((v) => v.comercialId === c.id && Date.parse(v.fin) > desde),
          leads: new Map(leads.map((l) => [l.id, l])),
          inmuebles: new Map(inmuebles.map((i) => [i.ref, i])),
          urlPanel: (leadId) => `${entorno.urlBase}/app?agencia=${agencia.id}&lead=${leadId}`,
          ahora: new Date(),
        }),
      );
    }),
  );

  // ---------- Sesión ----------

  // Por IP: 10 fallos en 15 min. Por cuenta: 8 fallos en 15 min (aunque cambien de IP).
  const intentosIp = limitador(10, 15 * 60_000);
  const intentosCuenta = limitador(8, 15 * 60_000);
  app.post(
    "/api/auth/entrar",
    a(async (req, res) => {
      const ip = req.ip ?? "?";
      const email = String(req.body?.email ?? "").trim().toLowerCase().slice(0, 200);
      const ahora = reloj().getTime();
      if (intentosIp.bloqueado(ip, ahora) || intentosCuenta.bloqueado(email, ahora)) {
        return res.status(429).json({ error: "Demasiados intentos. Prueba en unos minutos." });
      }
      const r = await usuarios.entrar(email, String(req.body?.contrasena ?? ""), String(req.body?.codigo ?? ""), { ip, ahora: reloj() });
      if (r.estado === "falta_codigo") return res.status(401).json({ necesitaCodigo: true, error: "Escribe el código de tu app de verificación" });
      if (r.estado !== "ok") {
        intentosIp.fallo(ip, ahora);
        const n = intentosCuenta.fallo(email, ahora);
        const usuario = r.estado === "codigo_mal" ? r.usuario : undefined;
        await registro.anotar(req, r.estado === "codigo_mal" ? "codigo_fallido" : "entrada_fallida", { usuarioId: usuario?.id, email });
        if (n === 8) await registro.anotar(req, "cuenta_bloqueada", { usuarioId: usuario?.id, email, detalle: { minutos: 15 } });
        if (r.estado === "codigo_mal") return res.status(401).json({ necesitaCodigo: true, error: "El código no es correcto o ya se usó" });
        return res.status(401).json({ error: "Email o contraseña incorrectos" });
      }
      intentosIp.limpiar(ip);
      intentosCuenta.limpiar(email);
      if (r.usuario.rol === "superadmin") await registro.anotar(req, "entrada", { usuarioId: r.usuario.id, email, detalle: { dosPasos: r.usuario.sesionVerificada === true } });
      ponerCookieSesion(res, r.token, r.usuario.rol);
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/auth/salir",
    a(async (req, res) => {
      const t = leerCookie(req, COOKIE);
      if (t) {
        const u = await usuarios.usuarioDeSesion(t).catch(() => undefined);
        if (u?.rol === "superadmin") await registro.anotar(req, "salida", { usuarioId: u.id, email: u.email });
        await usuarios.cerrarSesion(t);
      }
      ponerCookieSesion(res, null);
      res.json({ ok: true });
    }),
  );

  // ---------- Recuperar la contraseña (y poner la primera, al ser invitado) ----------

  const correo = opciones.correo ?? canales.enviarEmail;
  const pedidosRecuperar = limitador(5, 15 * 60_000);
  const enlacesProbados = limitador(30, 15 * 60_000);
  app.post(
    "/api/auth/recuperar",
    a(async (req, res) => {
      const ip = req.ip ?? "?";
      const ahora = reloj().getTime();
      if (pedidosRecuperar.bloqueado(ip, ahora)) return res.status(429).json({ error: "Demasiados intentos. Prueba en unos minutos." });
      pedidosRecuperar.fallo(ip, ahora);
      const email = String(req.body?.email ?? "").trim();
      // Siempre la misma respuesta: no se revela si el email tiene cuenta
      const u = email ? await usuarios.paraRecuperar(email) : undefined;
      if (u) {
        const token = await usuarios.crearEnlaceContrasena(u.id, "recuperar", 1, reloj());
        await correo({
          para: u.email,
          asunto: "Pon una contraseña nueva",
          nombreRemitente: entorno.suarex.nombreComercial,
          texto: [
            `Hola, ${u.nombre}:`,
            "",
            "Alguien (seguramente tú) ha pedido cambiar la contraseña del panel. Para ponerla nueva, abre este enlace:",
            "",
            `${entorno.urlBase}/contrasena#${token}`,
            "",
            "Caduca en 1 hora y solo sirve una vez. Si no lo has pedido tú, no hagas nada: tu contraseña sigue igual.",
          ].join("\n"),
        }).catch((e: Error) => console.error("[recuperar] No se pudo enviar el email:", e.message));
      }
      res.json({ ok: true });
    }),
  );
  app.post(
    "/api/auth/enlace",
    a(async (req, res) => {
      const ip = req.ip ?? "?";
      if (enlacesProbados.bloqueado(ip)) return res.status(429).json({ error: "Demasiados intentos. Prueba en unos minutos." });
      const d = await usuarios.verEnlaceContrasena(String(req.body?.token ?? ""), reloj());
      if (!d) enlacesProbados.fallo(ip);
      if (!d) return res.status(404).json({ error: "El enlace ha caducado o ya se usó. Pide otro desde la pantalla de entrada." });
      res.json(d);
    }),
  );
  app.post(
    "/api/auth/contrasena-nueva",
    a(async (req, res) => {
      try {
        const ip = req.ip ?? "?";
        if (enlacesProbados.bloqueado(ip)) return res.status(429).json({ error: "Demasiados intentos. Prueba en unos minutos." });
        const sesionNueva = await usuarios.usarEnlaceContrasena(String(req.body?.token ?? ""), String(req.body?.contrasena ?? ""), reloj(), ip);
        if (sesionNueva === null) {
          enlacesProbados.fallo(ip);
          return res.status(400).json({ error: "El enlace ha caducado o ya se usó. Pide otro desde la pantalla de entrada." });
        }
        // Con verificación en dos pasos no se abre sesión: hay que entrar con la contraseña y el código
        if (!sesionNueva) return res.json({ ok: true, entrar: true });
        ponerCookieSesion(res, sesionNueva);
        res.json({ ok: true });
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    }),
  );

  const sesion = requiereSesion(usuarios);

  app.get(
    "/api/yo",
    sesion,
    a(async (req, res) => {
      const u = req.usuario!;
      // Un superadmin sin el segundo paso no ve ninguna agencia: el panel le lleva a /admin a activarlo
      const lista = u.rol === "superadmin" ? (esSuperadminVerificado(u) ? await agencias.listar() : []) : [await agencias.porId(u.agenciaId!)].filter(Boolean);
      res.json({ usuario: u, agencias: lista.map((x) => ({ id: x!.id, nombre: x!.nombre, slug: x!.slug, modoDemo: x!.modoDemo, activa: x!.activa, plan: x!.plan })) });
    }),
  );

  app.post(
    "/api/yo/contrasena",
    sesion,
    a(async (req, res) => {
      // Se pide la actual: una sesión robada no basta para quedarse con la cuenta
      if (!(await usuarios.contrasenaCorrecta(req.usuario!.id, String(req.body?.actual ?? "")))) return res.status(400).json({ error: "La contraseña actual no es correcta" });
      try {
        await usuarios.cambiarContrasena(req.usuario!.id, String(req.body?.contrasena ?? ""));
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      if (req.usuario!.rol === "superadmin") await registro.anotar(req, "contrasena_cambiada", { usuarioId: req.usuario!.id, email: req.usuario!.email });
      ponerCookieSesion(res, null);
      res.json({ ok: true });
    }),
  );

  // Perfil del propio usuario: nombre, teléfono, cargo y foto
  app.patch(
    "/api/yo",
    sesion,
    a(async (req, res) => {
      try {
        res.json(await usuarios.actualizarPerfil(req.usuario!.id, req.body ?? {}));
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    }),
  );
  app.put(
    "/api/yo/foto",
    sesion,
    a(async (req, res) => {
      try {
        res.json(await usuarios.ponerFoto(req.usuario!.id, String(req.body?.foto ?? "")));
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    }),
  );
  app.delete("/api/yo/foto", sesion, a(async (req, res) => res.json(await usuarios.quitarFoto(req.usuario!.id))));
  app.get(
    "/api/yo/foto",
    sesion,
    a(async (req, res) => {
      const f = await usuarios.foto(req.usuario!.id);
      if (!f) return res.sendStatus(404);
      res.set({ "Content-Type": f.tipo, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" });
      res.send(f.datos);
    }),
  );

  // Telegram del equipo: avisos al momento y asistente interno en el bot de la agencia
  app.get(
    "/api/yo/telegram",
    sesion,
    a(async (req, res) => {
      const u = (await usuarios.porId(req.usuario!.id))!;
      const ag = u.agenciaId ? await agencias.porId(u.agenciaId) : undefined;
      res.json({ vinculado: Boolean(u.telegramVinculado), bot: ag?.telegramBot ?? null });
    }),
  );
  app.post(
    "/api/yo/telegram",
    sesion,
    a(async (req, res) => {
      const u = req.usuario!;
      const ag = u.agenciaId ? await agencias.porId(u.agenciaId) : undefined;
      if (!ag?.telegramBot) return res.status(400).json({ error: "La agencia aún no tiene bot de Telegram. Un administrador lo conecta en Canales." });
      const codigo = await usuarios.codigoTelegram(u.id, (opciones.ahora ?? (() => new Date()))());
      res.json({ codigo, bot: ag.telegramBot, enlace: `https://t.me/${ag.telegramBot}?start=equipo-${codigo}`, minutos: 15 });
    }),
  );
  app.delete(
    "/api/yo/telegram",
    sesion,
    a(async (req, res) => {
      await usuarios.desvincularTelegram(req.usuario!.id);
      res.json({ ok: true });
    }),
  );

  // ---------- Superadmin (SuarEx) ----------

  // Lista opcional de IPs desde las que se puede usar el panel de SuarEx (ADMIN_IPS="1.2.3.4, 5.6.7.8")
  const ipsAdmin = (process.env.ADMIN_IPS ?? "").split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const ipPermitida = (req: Request) => !ipsAdmin.length || ipsAdmin.includes(String(req.ip ?? "").replace(/^::ffff:/, ""));
  /**
   * Panel y API de SuarEx: solo el superadmin, con la sesión abierta con el segundo paso y desde
   * una IP permitida. A los demás se les responde 404, como si no existiera.
   */
  const soloSuperadmin = (req: Request, res: Response, next: NextFunction) => {
    const u = req.usuario;
    if (esSuperadminVerificado(u) && ipPermitida(req)) return next();
    if (u?.rol === "superadmin" && ipPermitida(req)) return res.status(403).json({ error: "Activa la verificación en dos pasos en /admin para usar el panel de SuarEx", dosPasos: true });
    void registro.anotar(req, "acceso_denegado", { usuarioId: u?.id, email: u?.email, detalle: { ruta: req.originalUrl.slice(0, 200), rol: u?.rol ?? null } });
    return res.status(404).json({ error: "No encontrado" });
  };
  /** Solo el rol superadmin (aunque aún no tenga el segundo paso): para activarlo. */
  const superadminSinVerificar = (req: Request, res: Response, next: NextFunction) =>
    req.usuario?.rol === "superadmin" && ipPermitida(req) ? next() : res.status(404).json({ error: "No encontrado" });

  // ----- Verificación en dos pasos del superadmin -----
  app.get(
    "/api/admin/dos-pasos",
    sesion,
    superadminSinVerificar,
    a(async (req, res) => {
      const u = req.usuario!;
      res.json({ activa: Boolean(u.dosPasosActivo), sesionVerificada: esSuperadminVerificado(u), codigosRestantes: u.dosPasosActivo ? await usuarios.codigosRecuperacionRestantes(u.id) : 0 });
    }),
  );
  app.post(
    "/api/admin/dos-pasos/preparar",
    sesion,
    superadminSinVerificar,
    a(async (req, res) => {
      const u = req.usuario!;
      const secreto = await usuarios.prepararDosPasos(u.id);
      if (!secreto) return res.status(409).json({ error: "La verificación en dos pasos ya está activada" });
      const url = urlOtpauth(secreto, u.email, entorno.suarex.nombreComercial.split(" ")[0] || "SuarEx");
      const qr = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
      res.json({ secreto: secreto.replace(/(.{4})/g, "$1 ").trim(), url, qr });
    }),
  );
  const codigosActivacion = limitador(6, 15 * 60_000);
  app.post(
    "/api/admin/dos-pasos/activar",
    sesion,
    superadminSinVerificar,
    a(async (req, res) => {
      const u = req.usuario!;
      if (codigosActivacion.bloqueado(u.id)) return res.status(429).json({ error: "Demasiados intentos. Prueba en unos minutos." });
      // Se pide otra vez la contraseña: una cookie robada no basta para poner un móvil ajeno
      if (!(await usuarios.contrasenaCorrecta(u.id, String(req.body?.contrasena ?? "")))) {
        codigosActivacion.fallo(u.id);
        return res.status(400).json({ error: "La contraseña no es correcta" });
      }
      const codigos = await usuarios.activarDosPasos(u.id, String(req.body?.codigo ?? ""), leerCookie(req, COOKIE)!, reloj());
      if (!codigos) {
        codigosActivacion.fallo(u.id);
        return res.status(400).json({ error: "El código no es correcto. Mira la hora del móvil y escribe el que sale ahora." });
      }
      await registro.anotar(req, "dos_pasos_activada", { usuarioId: u.id, email: u.email });
      // Aviso por email: si no lo ha hecho él, sabrá que alguien tiene su contraseña
      await correo({
        para: u.email,
        asunto: "Verificación en dos pasos activada",
        nombreRemitente: entorno.suarex.nombreComercial,
        texto: [
          `Hola, ${u.nombre}:`,
          "",
          `Se acaba de activar la verificación en dos pasos en tu cuenta del panel de SuarEx desde la IP ${req.ip ?? "desconocida"}.`,
          "",
          "Si no has sido tú, cambia la contraseña y quita la verificación desde el servidor (npx tsx src/quitarDosPasos.ts tu@email) para volver a ponerla con tu móvil.",
        ].join("\n"),
      }).catch((e: Error) => console.error("[dos-pasos] No se pudo enviar el aviso:", e.message));
      res.json({ ok: true, codigosRecuperacion: codigos });
    }),
  );
  app.post(
    "/api/admin/dos-pasos/codigos",
    sesion,
    soloSuperadmin,
    a(async (req, res) => {
      const u = req.usuario!;
      if (!(await usuarios.contrasenaCorrecta(u.id, String(req.body?.contrasena ?? "")))) return res.status(400).json({ error: "La contraseña no es correcta" });
      const codigos = await usuarios.nuevosCodigosRecuperacion(u.id);
      await registro.anotar(req, "codigos_recuperacion_nuevos", { usuarioId: u.id, email: u.email });
      res.json({ codigosRecuperacion: codigos });
    }),
  );

  // ----- Registro de seguridad y sesiones abiertas -----
  app.get(
    "/api/admin/registro",
    sesion,
    soloSuperadmin,
    a(async (req, res) => res.json(await registro.ultimas(Number(req.query.limite) || 100))),
  );
  app.get(
    "/api/admin/sesiones",
    sesion,
    soloSuperadmin,
    a(async (req, res) => res.json(await usuarios.sesionesDe(req.usuario!.id))),
  );
  app.post(
    "/api/admin/sesiones/cerrar-otras",
    sesion,
    soloSuperadmin,
    a(async (req, res) => {
      const n = await usuarios.cerrarOtrasSesiones(req.usuario!.id, leerCookie(req, COOKIE)!);
      await registro.anotar(req, "sesiones_cerradas", { usuarioId: req.usuario!.id, email: req.usuario!.email, detalle: { cerradas: n } });
      res.json({ cerradas: n });
    }),
  );

  // Personas con acceso al panel de cada agencia (para el límite de usuarios del plan)
  const usuariosPorAgencia = async () =>
    new Map((await db.query("select agencia_id, count(*)::int as n from usuarios where agencia_id is not null group by agencia_id")).map((f: any) => [f.agencia_id, f.n]));
  app.get(
    "/api/admin/agencias",
    sesion,
    soloSuperadmin,
    a(async (_req, res) => {
      const [lista, n] = await Promise.all([agencias.listar(), usuariosPorAgencia()]);
      res.json(lista.map((x) => ({ ...x, usuarios: n.get(x.id) ?? 0 })));
    }),
  );
  // Uso y gasto por agencia en un mes, para el panel de SuarEx
  app.get(
    "/api/admin/uso",
    sesion,
    soloSuperadmin,
    a(async (req, res) => {
      const q = String(req.query.mes ?? "");
      const mes = /^\d{4}-(0[1-9]|1[0-2])$/.test(q) ? q : (opciones.ahora?.() ?? new Date()).toISOString().slice(0, 7);
      const [uso, incidencias] = await Promise.all([usoDelMes(db, mes), motor.incidencias.listar({ estado: "pendientes" })]);
      res.json({ mes, agencias: uso.map((u) => ({ ...u, incidenciasAbiertas: incidencias.filter((i) => i.agenciaId === u.agenciaId).length })) });
    }),
  );

  app.post(
    "/api/admin/agencias",
    sesion,
    soloSuperadmin,
    a(async (req, res) => {
      const { nombre, modoDemo = false, admin } = req.body ?? {};
      if (!nombre || !admin?.email || !admin?.contrasena) return res.status(400).json({ error: "Faltan el nombre de la agencia y el email y la contraseña de su administrador" });
      const p = esquemaPlanAgencia.safeParse({ plan: req.body?.plan, plazo: req.body?.plazo });
      if (!p.success) return res.status(400).json({ error: p.error.issues[0].message });
      const ag = await agencias.crear({ nombre, modoDemo, plan: p.data.plan, plazo: p.data.plazo });
      try {
        await usuarios.crear({ email: admin.email, nombre: admin.nombre ?? admin.email, contrasena: admin.contrasena, rol: "admin", agenciaId: ag.id });
      } catch (e) {
        await db.query("delete from agencias where id = $1", [ag.id]);
        throw e;
      }
      await registro.anotar(req, "agencia_creada", { usuarioId: req.usuario!.id, email: req.usuario!.email, detalle: { agenciaId: ag.id, nombre: ag.nombre, plan: ag.plan, adminEmail: String(admin.email).toLowerCase() } });
      res.json(ag);
    }),
  );

  // Incidencias de todas las agencias
  app.get(
    "/api/admin/incidencias",
    sesion,
    soloSuperadmin,
    a(async (req, res) => {
      const e = String(req.query.estado ?? "");
      const estado = (["abierta", "en_curso", "resuelta", "pendientes"].includes(e) ? e : undefined) as any;
      res.json(await motor.incidencias.listar({ estado }));
    }),
  );
  app.get(
    "/api/admin/incidencias/:id",
    sesion,
    soloSuperadmin,
    a(async (req, res) => {
      const inc = await motor.incidencias.porId(String(req.params.id));
      if (!inc) return res.sendStatus(404);
      res.json(inc);
    }),
  );
  app.post(
    "/api/admin/incidencias/:id/respuesta",
    sesion,
    soloSuperadmin,
    a(async (req, res) => {
      const r = esquemaRespuesta.safeParse(req.body);
      if (!r.success) return res.status(400).json({ error: "Escribe la respuesta" });
      const inc = await motor.responderIncidenciaSuarex(String(req.params.id), req.usuario!, r.data.texto, r.data.estado);
      if (!inc) return res.sendStatus(404);
      await registro.anotar(req, "incidencia_respondida", { usuarioId: req.usuario!.id, email: req.usuario!.email, detalle: { incidenciaId: inc.id, agenciaId: inc.agenciaId } });
      res.json(inc);
    }),
  );
  app.put(
    "/api/admin/incidencias/:id/estado",
    sesion,
    soloSuperadmin,
    a(async (req, res) => {
      const estado = String(req.body?.estado ?? "");
      if (!["abierta", "en_curso", "resuelta"].includes(estado)) return res.status(400).json({ error: "Estado no válido" });
      const inc = await motor.incidencias.porId(String(req.params.id));
      if (!inc) return res.sendStatus(404);
      await motor.incidencias.cambiarEstado(inc.id, estado as any);
      await registro.anotar(req, "incidencia_estado", { usuarioId: req.usuario!.id, email: req.usuario!.email, detalle: { incidenciaId: inc.id, estado } });
      res.json(await motor.incidencias.porId(inc.id));
    }),
  );

  app.put(
    "/api/admin/agencias/:id",
    sesion,
    soloSuperadmin,
    a(async (req, res) => {
      const { activa, modoDemo, plan, plazo, planHasta } = req.body ?? {};
      const p = esquemaPlanAgencia.safeParse({ plan, plazo, planHasta });
      if (!p.success) return res.status(400).json({ error: p.error.issues[0].message });
      const id = String(req.params.id);
      if (!(await agencias.porId(id))) return res.sendStatus(404);
      if (activa !== undefined && typeof activa !== "boolean") return res.status(400).json({ error: "activa tiene que ser true o false" });
      if (modoDemo !== undefined && typeof modoDemo !== "boolean") return res.status(400).json({ error: "modoDemo tiene que ser true o false" });
      if (activa !== undefined || modoDemo !== undefined) await agencias.actualizar(id, { activa, modoDemo });
      await registro.anotar(req, "agencia_cambiada", { usuarioId: req.usuario!.id, email: req.usuario!.email, detalle: { agenciaId: id, cambios: { activa, modoDemo, ...p.data } } });
      // Cambiar de plan es inmediato. Bajar no borra ni desactiva nada (ni usuarios ni datos).
      if (p.data.plan || p.data.plazo || p.data.planHasta !== undefined) await agencias.cambiarPlan(id, p.data, opciones.ahora?.() ?? new Date());
      const x = (await agencias.porId(id))!;
      res.json({ ...x, usuarios: (await usuariosPorAgencia()).get(id) ?? 0 });
    }),
  );

  // ---------- Agencia ----------

  const ag = express.Router({ mergeParams: true });
  app.use("/api/agencias/:agenciaId", sesion, ag);

  const acceso = (roles: Rol[]) => (req: Request, res: Response, next: NextFunction) =>
    puedeEnAgencia(req.usuario!, String(req.params.agenciaId), roles) ? next() : res.sendStatus(403);
  const lectura = acceso(["admin", "comercial"]);
  const admin = acceso(["admin"]);

  /** Propuestas listas para pintar: con el texto que se enviaría y si WhatsApp obliga a usar la plantilla. */
  async function conBorrador(agenciaId: string, ps: PropuestaCruce[], leads: Lead[], inmuebles: Inmueble[]) {
    const res = [];
    for (const p of ps) {
      const lead = leads.find((l) => l.id === p.leadId);
      if (!lead) continue;
      const b = await motor.borradorPropuesta(agenciaId, p, lead, inmuebles);
      if (b) res.push({ ...p, ...b });
    }
    return res;
  }
  const idAg = (req: Request) => String(req.params.agenciaId);

  /** 403 con el plan necesario: el panel lo usa para mostrar el candado. */
  const sinPlan = (res: Response, f: Funcion) => {
    const p = PLANES[planMinimo(f)];
    return res.status(403).json({ error: `Tu plan no incluye esta función. Está disponible en el plan ${p.nombre}.`, planNecesario: p.id });
  };
  /** Bloquea el endpoint si el plan de la agencia no incluye la función (no basta con esconder el botón). */
  const requierePlan = (f: Funcion) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const x = await agencias.porId(idAg(req));
      if (!x) return res.sendStatus(404);
      return tiene(x, f) ? next() : sinPlan(res, f);
    } catch (e) {
      next(e);
    }
  };
  const cuantosUsuarios = async (agenciaId: string) => (await usuarios.deAgencia(agenciaId)).length;
  const demo = (req: Request, res: Response, next: NextFunction) =>
    agencias
      .porId(idAg(req))
      .then((x) => (x?.modoDemo ? next() : res.status(403).json({ error: "Solo disponible en agencias en modo demo" })))
      .catch(next);

  const sinHistorial = (l: Lead) => l;
  const resumenLead = (l: Lead) => {
    const ult = l.mensajes.at(-1);
    return {
      ...sinHistorial(l),
      mensajes: ult ? [ult] : [],
      nMensajes: l.mensajes.length,
      mensajesAgente: l.mensajes.filter((m) => m.de === "agente").length,
      contestado: l.mensajes.some((m) => m.de !== "lead"),
      // Canales por los que ha escrito (una ficha puede juntar varios) y si se le puede escribir libremente por cada red de Meta
      canales: [...new Set(l.mensajes.filter((m) => m.de === "lead").map((m) => m.canal))],
      ventanas: Object.fromEntries((["whatsapp", "messenger", "instagram"] as const).map((c) => [c, !motor.fueraDeVentana(l, c)])),
      // Cambia cuando hay mensajes nuevos o alguno no se ha entregado: el panel vuelve a pedir la conversación
      version: `${l.mensajes.length}-${ult?.id ?? ""}-${l.mensajes.filter((m) => m.error).length}`,
    };
  };

  const duplicadosDe = async (repo: ReturnType<typeof motor.repo>) => posiblesDuplicados(await repo.fichasParaCruce(), await repo.distintos());

  ag.get(
    "/estado",
    lectura,
    a(async (req, res) => {
      const agencia = await agencias.porId(idAg(req));
      if (!agencia) return res.sendStatus(404);
      const repo = motor.repo(agencia.id);
      const [leads, visitas, avisos, inmuebles, comerciales, notas, pendientes, nUsuarios, duplicados, absorbidos] = await Promise.all([
        repo.leads(), repo.visitas(), repo.avisos(), repo.inmuebles(), repo.comerciales(), repo.cuentaNotas(),
        tiene(agencia, "oportunidades") ? repo.propuestas("pendiente") : Promise.resolve([]),
        cuantosUsuarios(agencia.id),
        duplicadosDe(repo),
        repo.absorbidos(),
      ]);
      // Cuántos posibles duplicados tiene cada contacto (la tarjeta de la lista lo marca)
      const nDuplicados: Record<string, number> = {};
      for (const d of duplicados) for (const id of [d.a, d.b]) nDuplicados[id] = (nDuplicados[id] ?? 0) + 1;
      res.json({
        agencia: { id: agencia.id, slug: agencia.slug, nombre: agencia.nombre, asistente: agencia.config.asistente.nombre, zonaHoraria: agencia.config.horarioVisitas.zonaHoraria, modoDemo: agencia.modoDemo, preguntas: agencia.config.cualificacion ?? [], plantillas: plantillasParaEquipo(agencia.config), respuestasRapidas: agencia.config.respuestasRapidas ?? [], plan: resumenPlan(agencia, nUsuarios) },
        // La lista lleva solo el último mensaje de cada contacto: la conversación entera se pide al
        // abrirla (GET /leads/:id). Así el panel no se hace lento con cientos de contactos.
        leads: leads.map((l) => ({
          ...resumenLead(l),
          // Pasadas 24 h desde su último WhatsApp, Meta solo deja escribirle con plantilla
          fueraDeVentana: l.canal === "whatsapp" && motor.fueraDeVentana(l),
          // Messenger e Instagram no tienen plantillas: pasadas 24 h no se le puede contestar por ahí
          ventanaCerrada: (l.canal === "messenger" || l.canal === "instagram") && motor.fueraDeVentana(l),
          notasEquipo: notas.get(l.id) ?? 0,
          nDuplicados: nDuplicados[l.id] ?? 0,
          crm: fichaCrm(l, visitas, agencia.config.cualificacion ?? [], new Date(), agencia.config.horarioVisitas.zonaHoraria, !tiene(agencia, "ia_autonoma")),
        })),
        visitas,
        avisos,
        inmuebles,
        comerciales,
        propuestas: await conBorrador(agencia.id, pendientes, leads, inmuebles),
        metricas: metricas(leads, visitas.length),
        // Fichas que se han unido en otra: si el panel tenía abierta una, salta a la que queda
        absorbidos,
        modo: { whatsappReal: agencia.tieneWhatsapp, whatsappCompartido: agencia.tieneWhatsapp && agencia.whatsappModo === "compartido", telegramBot: agencia.telegramBot, paginaFacebook: agencia.metaPagina?.nombre ?? null, instagram: agencia.metaPagina?.instagramUsuario ?? null, emailReal: entorno.email.activo, modelo: entorno.modelo },
      });
    }),
  );

  ag.get("/eventos", lectura, (req, res) => {
    const id = idAg(req);
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
    const enviar = (e: { agenciaId: string; evento: string }) => {
      if (e.agenciaId === id) res.write(`data: ${JSON.stringify({ evento: e.evento })}\n\n`);
    };
    bus.on("cambio", enviar);
    const latido = setInterval(() => res.write(": ok\n\n"), 25_000);
    req.on("close", () => {
      bus.off("cambio", enviar);
      clearInterval(latido);
    });
  });

  ag.post(
    "/leads/:leadId/responder",
    lectura,
    a(async (req, res) => {
      const texto = String(req.body?.texto ?? "").trim();
      if (!texto) return res.status(400).json({ error: "Escribe un mensaje" });
      try {
        const canal = req.body?.canal;
        if (canal !== undefined && !["whatsapp", "email", "telegram", "messenger", "instagram"].includes(canal)) return res.status(400).json({ error: "Canal no válido" });
        await motor.responderComoComercial(idAg(req), String(req.params.leadId), texto, req.usuario!.nombre, canal);
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      res.json({ ok: true });
    }),
  );
  // Escribir por WhatsApp con una plantilla aprobada (pasadas 24 h o a quien aún no ha escrito)
  ag.post(
    "/leads/:leadId/plantilla",
    lectura,
    a(async (req, res) => {
      const nombre = String(req.body?.nombre ?? "");
      try {
        await motor.enviarPlantillaComercial(idAg(req), String(req.params.leadId), nombre, req.usuario!.nombre);
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      res.json({ ok: true });
    }),
  );
  // Fotos y documentos que ha mandado un cliente: solo con sesión de la agencia
  ag.get(
    "/archivos/:archivoId",
    lectura,
    a(async (req, res) => {
      const id = String(req.params.archivoId);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.sendStatus(404);
      const f = await motor.repo(idAg(req)).archivo(id);
      if (!f) return res.sendStatus(404);
      const enLinea = /^image\/(jpeg|png|gif|webp)$|^application\/pdf$/.test(f.tipo);
      const nombre = (f.nombre ?? `archivo-${id.slice(0, 8)}`).replace(/[^\w.\- ]/g, "_");
      res.set({
        "Content-Type": enLinea ? f.tipo : "application/octet-stream",
        "Content-Disposition": `${enLinea ? "inline" : "attachment"}; filename="${nombre}"`,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      });
      res.send(f.datos);
    }),
  );
  // Chat de prueba del asistente (Configuración): no envía nada a nadie
  ag.get("/prueba", lectura, a(async (req, res) => res.json({ mensajes: await motor.chatDePrueba(idAg(req), req.usuario!.id) })));
  ag.post(
    "/prueba",
    lectura,
    a(async (req, res) => {
      const texto = typeof req.body?.texto === "string" ? req.body.texto.trim().slice(0, 2000) : "";
      if (!texto) return res.status(400).json({ error: "Escribe un mensaje" });
      try {
        const respuesta = await motor.probar(idAg(req), req.usuario!.id, texto);
        res.json({ respuesta, mensajes: await motor.chatDePrueba(idAg(req), req.usuario!.id) });
      } catch (e) {
        res.status(502).json({ error: `El asistente ha fallado: ${(e as Error).message}` });
      }
    }),
  );
  ag.delete("/prueba", lectura, a(async (req, res) => {
    await motor.reiniciarPrueba(idAg(req), req.usuario!.id);
    res.json({ ok: true });
  }));
  // Borrador de respuesta para revisar: no envía nada
  ag.post(
    "/leads/:leadId/sugerir",
    lectura,
    a(async (req, res) => {
      try {
        res.json({ texto: await motor.sugerirRespuesta(idAg(req), String(req.params.leadId), req.usuario!.nombre) });
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    }),
  );
  // Contacto apuntado a mano: alguien que llama o entra en la oficina
  ag.post(
    "/leads",
    lectura,
    a(async (req, res) => {
      const r = esquemaNuevoLead.safeParse(req.body ?? {});
      if (!r.success) return res.status(400).json({ error: r.error.issues.map((i) => i.message).join("; ") });
      const d = r.data;
      const u = req.usuario!;
      const repo = motor.repo(idAg(req));
      const existente = await repo.buscarLead({ telefono: d.telefono, email: d.email });
      if (existente) return res.status(409).json({ error: `Ya existe: ${existente.nombre ?? existente.telefono ?? existente.email}. Te lo abro.`, leadId: existente.id });
      if (d.inmuebleRef && !(await repo.inmuebles()).some((i) => i.ref === d.inmuebleRef)) return res.status(400).json({ error: `No existe el inmueble ${d.inmuebleRef}` });
      const comerciales = await repo.comerciales();
      // Si no se elige, se lo queda quien lo apunta (si es comercial)
      const comercialId = d.comercialId ?? u.comercialId ?? null;
      if (comercialId && !comerciales.some((c) => c.id === comercialId)) return res.status(400).json({ error: "Ese comercial no es de esta agencia" });
      if (d.plantilla && !d.telefono) return res.status(400).json({ error: "Para escribirle por WhatsApp hace falta su teléfono" });
      const lead = await repo.crearLead({
        canal: d.telefono ? "whatsapp" : "email",
        origen: "a mano",
        nombre: d.nombre,
        telefono: d.telefono,
        email: d.email,
        inmuebleRef: d.inmuebleRef,
        comercialId,
        asuntoEmail: d.telefono ? undefined : "Tu consulta",
      });
      await repo.anadirMensaje(lead.id, { de: "sistema", canal: lead.canal, texto: `Contacto apuntado a mano por ${u.nombre}.` });
      if (d.nota) await repo.crearNota(lead.id, { autorId: u.id, autor: u.nombre, texto: d.nota });
      if (d.plantilla) {
        try {
          await motor.enviarPlantillaComercial(idAg(req), lead.id, d.plantilla, u.nombre);
        } catch (e) {
          return res.status(201).json({ leadId: lead.id, aviso: `Contacto creado, pero no se ha podido escribirle: ${(e as Error).message}` });
        }
      }
      res.status(201).json({ leadId: lead.id });
    }),
  );
  // Buscador de Conversaciones: llega también a los contactos que no están entre los 200 recientes
  ag.get(
    "/buscar",
    lectura,
    a(async (req, res) => {
      const q = String(req.query.q ?? "").trim().slice(0, 80);
      if (q.length < 2) return res.json([]);
      res.json((await motor.repo(idAg(req)).buscarLeads(q)).map(resumenLead));
    }),
  );
  // La conversación completa de un contacto (la lista de /estado solo lleva el último mensaje)
  ag.get(
    "/leads/:leadId",
    lectura,
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      const id = String(req.params.leadId);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.sendStatus(404);
      const lead = await repo.lead(id);
      if (!lead) {
        const unidoA = (await repo.absorbidos(3650))[id];
        return unidoA ? res.status(404).json({ unidoA }) : res.sendStatus(404);
      }
      const [uniones, duplicados] = await Promise.all([repo.uniones(lead.id), duplicadosDe(repo)]);
      const mios = duplicados.filter((d) => d.a === lead.id || d.b === lead.id);
      const otros = await Promise.all(mios.map((d) => repo.lead(d.a === lead.id ? d.b : d.a)));
      const r = resumenLead(lead);
      res.json({
        ...sinHistorial(lead),
        fueraDeVentana: lead.canal === "whatsapp" && motor.fueraDeVentana(lead),
        ventanaCerrada: (lead.canal === "messenger" || lead.canal === "instagram") && motor.fueraDeVentana(lead),
        canales: r.canales,
        ventanas: r.ventanas,
        version: r.version,
        uniones,
        duplicados: mios.flatMap((d, i) => {
          const o = otros[i];
          if (!o) return [];
          return [{ id: o.id, nombre: o.nombre ?? null, telefono: o.telefono ?? null, email: o.email ?? null, canal: o.canal, canales: motor.canalesDe(o), inmuebleRef: o.inmuebleRef ?? null, creadoEn: o.creadoEn, motivos: d.motivos, fuerte: d.fuerte }];
        }),
      });
    }),
  );
  // «Es personal»: el número pasa a la lista de contactos personales y su conversación sale del CRM
  ag.post(
    "/leads/:leadId/personal",
    admin,
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      const lead = await repo.lead(String(req.params.leadId));
      if (!lead) return res.sendStatus(404);
      if (!lead.telefono) return res.status(400).json({ error: "Este contacto no tiene teléfono" });
      await repo.clasificarContactosWhatsApp([{ telefono: lead.telefono, nombre: lead.nombre }], "personal", "conversacion");
      await repo.borrarLead(lead.id);
      res.json({ ok: true });
    }),
  );
  ag.delete(
    "/leads/:leadId",
    admin,
    a(async (req, res) => {
      const ok = await motor.repo(idAg(req)).borrarLead(String(req.params.leadId));
      if (!ok) return res.sendStatus(404);
      res.json({ ok: true });
    }),
  );

  // Pestaña Clientes: todos los contactos (no solo los 200 recientes de /estado), sin conversación
  ag.get("/clientes", lectura, a(async (req, res) => res.json(await motor.repo(idAg(req)).clientes())));
  // Ficha completa de un cliente, desglosada: datos, visitas (también las pasadas y canceladas),
  // notas del equipo, documentos que ha mandado, operaciones y un resumen de la conversación
  ag.get(
    "/clientes/:leadId",
    lectura,
    a(async (req, res) => {
      const agencia = await agencias.porId(idAg(req));
      if (!agencia) return res.sendStatus(404);
      const repo = motor.repo(agencia.id);
      const id = String(req.params.leadId);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.sendStatus(404);
      const lead = await repo.lead(id);
      if (!lead || lead.prueba) return res.sendStatus(404);
      const [visitas, notas, archivos, operaciones] = await Promise.all([repo.visitasDe(id), repo.notas(id), repo.archivosDe(id), repo.operaciones()]);
      const { mensajes, ...ficha } = lead;
      const porQuien = { lead: 0, agente: 0, comercial: 0 };
      for (const m of mensajes) if (m.de in porQuien) porQuien[m.de as keyof typeof porQuien]++;
      const reales = mensajes.filter((m) => m.de !== "sistema");
      res.json({
        ...ficha,
        crm: fichaCrm(lead, visitas, agencia.config.cualificacion ?? [], reloj(), agencia.config.horarioVisitas.zonaHoraria, !tiene(agencia, "ia_autonoma")),
        conversacion: {
          ...porQuien,
          canales: [...new Set(reales.map((m) => m.canal))],
          primero: reales[0]?.en ?? null,
          ultimo: reales.at(-1) ? { de: reales.at(-1)!.de, texto: reales.at(-1)!.texto.slice(0, 300), en: reales.at(-1)!.en } : null,
          noEntregados: mensajes.filter((m) => m.error).length,
        },
        visitas,
        notasEquipo: notas,
        archivos,
        operaciones: operaciones.filter((o) => o.leadId === id),
      });
    }),
  );
  // Acciones en bloque sobre la lista de clientes (plan Agencia): asignar comercial, mover de etapa
  // o poner temperatura a muchos a la vez. Quien tenga una visita pendiente no se mueve de etapa.
  ag.post(
    "/clientes/lote",
    lectura,
    requierePlan("acciones_bloque"),
    a(async (req, res) => {
      const ids = Array.isArray(req.body?.ids) ? ([...new Set(req.body.ids.map(String))] as string[]) : [];
      if (!ids.length) return res.status(400).json({ error: "Elige al menos un cliente" });
      if (ids.length > 500) return res.status(400).json({ error: "Como mucho 500 de una vez" });
      if (ids.some((x) => !/^[0-9a-f-]{36}$/i.test(x))) return res.status(400).json({ error: "Identificador no válido" });
      const r = esquemaEdicionLead.pick({ comercialId: true, estado: true, temperatura: true }).safeParse(req.body?.cambios ?? {});
      if (!r.success || !Object.keys(r.data).length) return res.status(400).json({ error: "Elige qué cambiar: comercial, etapa o temperatura" });
      const repo = motor.repo(idAg(req));
      if (r.data.comercialId && !(await repo.comerciales()).some((c) => c.id === r.data.comercialId)) return res.status(400).json({ error: "Ese comercial no es de esta agencia" });
      const ahora = reloj().getTime();
      const conVisita = new Set((await repo.visitas()).filter((v) => Date.parse(v.fin) > ahora).map((v) => v.leadId));
      let cambiados = 0;
      const saltados: string[] = [];
      for (const id of ids) {
        const lead = await repo.lead(id);
        if (!lead || lead.prueba) continue;
        const cambios = { ...r.data };
        if (cambios.estado && cambios.estado !== lead.estado && conVisita.has(id)) {
          delete cambios.estado;
          saltados.push(id);
          if (!Object.keys(cambios).length) continue;
        }
        await repo.actualizarLead(id, cambios);
        cambiados++;
      }
      res.json({ cambiados, saltados: saltados.length });
    }),
  );
  // Borrar varios clientes a la vez, con su conversación, visitas, notas y documentos.
  // Borrar uno solo (desde su ficha) está en todos los planes.
  ag.post(
    "/clientes/borrar",
    admin,
    (req: Request, res: Response, next: NextFunction) => {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
      if (ids.length > 1) return requierePlan("acciones_bloque")(req, res, next);
      next();
    },
    a(async (req, res) => {
      const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))] as string[] : [];
      if (!ids.length) return res.status(400).json({ error: "Elige al menos un cliente" });
      if (ids.length > 500) return res.status(400).json({ error: "Como mucho 500 de una vez" });
      if (ids.some((x) => !/^[0-9a-f-]{36}$/i.test(x))) return res.status(400).json({ error: "Identificador no válido" });
      const borrados = await motor.repo(idAg(req)).borrarLeads(ids);
      res.json({ borrados: borrados.length });
    }),
  );
  // Envía ya el resumen diario a sus destinatarios (para probarlo desde Configuración)
  ag.post(
    "/resumen",
    admin,
    a(async (req, res) => {
      const para = await motor.enviarResumen(idAg(req));
      if (!para.length) return res.status(400).json({ error: "No hay a quién enviarlo: pon un email o crea un usuario administrador." });
      res.json({ ok: true, para });
    }),
  );
  // Ficha única: unir dos fichas del mismo cliente, decir que no son la misma persona o separar una unión
  const esId = (x: unknown) => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x);
  ag.post(
    "/leads/:leadId/unir",
    lectura,
    a(async (req, res) => {
      const id = String(req.params.leadId);
      const con = req.body?.con;
      if (!esId(id) || !esId(con) || id === con) return res.status(400).json({ error: "Elige otra ficha para unir" });
      try {
        const r = await motor.unir(idAg(req), id, con, "manual", req.usuario!.nombre);
        if (!r) return res.sendStatus(404);
        res.json(r);
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    }),
  );
  ag.post(
    "/leads/:leadId/distintos",
    lectura,
    a(async (req, res) => {
      const id = String(req.params.leadId);
      const con = req.body?.con;
      if (!esId(id) || !esId(con) || id === con) return res.status(400).json({ error: "Elige otra ficha" });
      if (!(await motor.repo(idAg(req)).marcarDistintos(id, con))) return res.sendStatus(404);
      res.json({ ok: true });
    }),
  );
  ag.post(
    "/uniones/:unionId/separar",
    lectura,
    a(async (req, res) => {
      const id = String(req.params.unionId);
      if (!esId(id)) return res.sendStatus(404);
      try {
        const r = await motor.separar(idAg(req), id, req.usuario!.nombre);
        if (!r) return res.sendStatus(404);
        res.json(r);
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    }),
  );
  ag.post("/leads/:leadId/devolver", lectura, a(async (req, res) => res.json(await motor.devolverAlAgente(idAg(req), String(req.params.leadId)))));
  ag.post("/leads/:leadId/pasar-a-persona", lectura, a(async (req, res) => res.json(await motor.pasarAPersona(idAg(req), String(req.params.leadId)))));

  // Ficha editable: el equipo corrige datos, temperatura, etapa, comercial o piso a mano
  ag.patch(
    "/leads/:leadId",
    lectura,
    a(async (req, res) => {
      const r = esquemaEdicionLead.safeParse(req.body ?? {});
      if (!r.success) return res.status(400).json({ error: r.error.issues.map((i) => `${i.path.join(".") || "datos"}: ${i.message}`).join("; ") });
      const repo = motor.repo(idAg(req));
      const lead = await repo.lead(String(req.params.leadId));
      if (!lead) return res.sendStatus(404);
      const d = r.data;
      if (d.comercialId && !(await repo.comerciales()).some((c) => c.id === d.comercialId)) return res.status(400).json({ error: "Ese comercial no es de esta agencia" });
      if (d.inmuebleRef && !(await repo.inmuebles()).some((i) => i.ref === d.inmuebleRef)) return res.status(400).json({ error: `No existe el inmueble ${d.inmuebleRef}` });
      if (d.estado && d.estado !== lead.estado) {
        const ahora = reloj().getTime();
        const pendiente = (await repo.visitas()).some((v) => v.leadId === lead.id && Date.parse(v.fin) > ahora);
        if (pendiente) return res.status(400).json({ error: "Tiene una visita pendiente: cámbiala o cancélala antes de moverle de etapa" });
      }
      const cambios: Partial<Lead> = { ...d, cualificacion: undefined };
      if (d.cualificacion) {
        const nueva = { ...lead.cualificacion };
        for (const [k, v] of Object.entries(d.cualificacion)) {
          if (v) nueva[k] = v;
          else delete nueva[k];
        }
        cambios.cualificacion = nueva;
      }
      const actualizado = await repo.actualizarLead(lead.id, cambios);
      // Si ahora tiene el teléfono o el email de otra ficha, es el mismo cliente: se unen
      if (d.telefono || d.email) {
        const queda = await motor.unirSiCoincide(idAg(req), lead.id);
        return res.json({ ...(await repo.lead(queda)), ...(queda !== lead.id ? { unidoA: queda } : {}) });
      }
      res.json(actualizado);
    }),
  );

  // Búsquedas guardadas de un contacto (como las demandas de InmoPC): se manda la lista entera
  ag.put(
    "/leads/:leadId/busquedas",
    lectura,
    a(async (req, res) => {
      const r = esquemaBusquedas.safeParse(req.body?.busquedas ?? req.body);
      if (!r.success) return res.status(400).json({ error: r.error.issues.map((i) => `${i.path.join(".") || "búsquedas"}: ${i.message}`).join("; ") });
      const repo = motor.repo(idAg(req));
      const lead = await repo.lead(String(req.params.leadId));
      if (!lead) return res.sendStatus(404);
      const hoy = reloj().toISOString();
      const busquedas = r.data.map((b) => ({ ...b, id: b.id || randomUUID(), creada: b.creada || hoy }));
      const actualizado = await repo.actualizarLead(lead.id, { busquedas });
      res.json({ busquedas: actualizado?.busquedas ?? [] });
    }),
  );

  // Notas del equipo en la ficha (no las ve el cliente ni el asistente)
  ag.get(
    "/leads/:leadId/notas",
    lectura,
    a(async (req, res) => res.json(await motor.repo(idAg(req)).notas(String(req.params.leadId)))),
  );
  ag.post(
    "/leads/:leadId/notas",
    lectura,
    a(async (req, res) => {
      const texto = String(req.body?.texto ?? "").trim();
      if (!texto) return res.status(400).json({ error: "Escribe la nota" });
      if (texto.length > 2000) return res.status(400).json({ error: "La nota es demasiado larga (máximo 2.000 caracteres)" });
      const u = req.usuario!;
      const nota = await motor.repo(idAg(req)).crearNota(String(req.params.leadId), { autorId: u.id, autor: u.nombre, texto });
      if (!nota) return res.sendStatus(404);
      res.json(nota);
    }),
  );
  ag.delete(
    "/leads/:leadId/notas/:notaId",
    lectura,
    a(async (req, res) => {
      const u = req.usuario!;
      // Cada uno borra sus notas; los administradores, cualquiera
      const ok = await motor.repo(idAg(req)).borrarNota(String(req.params.leadId), String(req.params.notaId), u.rol === "comercial" ? u.id : undefined);
      if (!ok) return res.status(404).json({ error: "No existe la nota o no es tuya" });
      res.json({ ok: true });
    }),
  );

  // Simulador (agencias en modo demo)
  ag.post(
    "/sim/whatsapp",
    lectura,
    demo,
    a(async (req, res) => {
      const { telefono, nombre, texto } = req.body ?? {};
      if (!telefono || !texto) return res.status(400).json({ error: "Faltan teléfono o texto" });
      const lead = await motor.recibirWhatsApp(idAg(req), { telefono, nombre, texto });
      res.json({ leadId: lead?.id ?? null, personal: !lead });
    }),
  );
  ag.post(
    "/sim/telegram",
    lectura,
    demo,
    a(async (req, res) => {
      const { chatId, nombre, texto } = req.body ?? {};
      if (!chatId || !texto) return res.status(400).json({ error: "Faltan chat o texto" });
      const lead = await motor.recibirTelegram(idAg(req), { chatId: String(chatId), nombre, texto });
      res.json({ leadId: lead.id });
    }),
  );
  ag.post(
    "/sim/social",
    lectura,
    demo,
    a(async (req, res) => {
      const { canal, id, nombre, texto } = req.body ?? {};
      if (canal !== "messenger" && canal !== "instagram") return res.status(400).json({ error: "Canal no válido" });
      if (!texto) return res.status(400).json({ error: "Falta el texto" });
      const lead = await motor.recibirSocial(idAg(req), { canal, remitenteId: String(id || `demo-${crypto.randomUUID()}`), nombre, texto });
      res.json({ leadId: lead.id });
    }),
  );
  ag.post(
    "/sim/email",
    lectura,
    demo,
    a(async (req, res) => {
      const { de, nombre, asunto = "Consulta", texto } = req.body ?? {};
      if (!de || !texto) return res.status(400).json({ error: "Faltan remitente o texto" });
      const lead = await entradaEmail(idAg(req), { de, nombre, asunto, texto });
      res.json({ leadId: lead.id });
    }),
  );
  ag.post(
    "/sim/portal",
    lectura,
    demo,
    a(async (req, res) => {
      const { portal = "idealista", ref, nombre, email, telefono, mensaje = "" } = req.body ?? {};
      const inm = (await motor.repo(idAg(req)).inmuebles()).find((i) => i.ref === ref);
      const correo = emailDePortalDeEjemplo({ portal, ref, nombre, email, telefono, mensaje, titulo: inm?.titulo });
      // Se procesa igual que un email real: se detecta y se lee el formato del portal
      const lead = await entradaEmail(idAg(req), { de: `avisos@${portal}.example`, asunto: correo.asunto, texto: correo.texto });
      res.json({ leadId: lead.id });
    }),
  );
  ag.post("/demo/seguimientos", lectura, demo, a(async (req, res) => res.json({ enviados: await motor.seguimientos(idAg(req), true) })));
  ag.post(
    "/demo/reiniciar",
    admin,
    demo,
    a(async (req, res) => {
      await motor.repo(idAg(req)).reiniciarConversaciones();
      res.json({ ok: true });
    }),
  );

  // Configuración (administradores de la agencia)
  ag.get(
    "/config",
    admin,
    a(async (req, res) => {
      const x = await agencias.porId(idAg(req));
      if (!x) return res.sendStatus(404);
      res.json({
        nombre: x.nombre,
        config: x.config,
        plan: resumenPlan(x, (await usuarios.deAgencia(x.id)).length),
        integraciones: {
          emailWebhook: `${entorno.urlBase}/webhooks/email/${x.emailToken}`,
          emailDireccion: entorno.email.dominioEntrante ? `${x.emailToken}@${entorno.email.dominioEntrante}` : null,
          whatsappWebhook: `${entorno.urlBase}/webhooks/whatsapp`,
          whatsappPhoneNumberId: x.whatsappPhoneNumberId,
          whatsappConectado: x.tieneWhatsapp,
          whatsappModo: x.whatsappModo,
          whatsappContactosPendientes: x.whatsappModo === "compartido" ? await motor.repo(x.id).contarContactosPendientes() : 0,
          whatsappPorRevisar: x.whatsappModo === "compartido" ? await motor.repo(x.id).contarPorRevisar() : 0,
          whatsappGestionPlantillas: Boolean((await agencias.credencialesWhatsApp(x.id))?.wabaId),
          telegramConectado: x.tieneTelegram,
          telegramBot: x.telegramBot,
          metaPagina: x.metaPagina,
          metaWebhook: `${entorno.urlBase}/webhooks/meta`,
          buzon: x.buzon,
        },
      });
    }),
  );
  // ---------- Quejas y peticiones de privacidad de los clientes (administración) ----------

  ag.get(
    "/solicitudes",
    admin,
    a(async (req, res) => res.json(await motor.repo(idAg(req)).solicitudes())),
  );
  ag.put(
    "/solicitudes/:solId",
    admin,
    a(async (req, res) => {
      const estado = String(req.body?.estado ?? "");
      if (!["abierta", "resuelta"].includes(estado)) return res.status(400).json({ error: "Estado no válido" });
      const nota = typeof req.body?.nota === "string" ? req.body.nota.trim().slice(0, 2000) || null : null;
      const ok = await motor.repo(idAg(req)).cambiarSolicitud(String(req.params.solId), estado as any, nota);
      if (!ok) return res.sendStatus(404);
      res.json({ ok: true });
    }),
  );

  // ---------- Incidencias hacia SuarEx (cualquier persona de la agencia) ----------

  ag.get(
    "/incidencias",
    lectura,
    a(async (req, res) => res.json(await motor.incidencias.listar({ agenciaId: idAg(req) }))),
  );
  ag.post(
    "/incidencias",
    lectura,
    a(async (req, res) => {
      const r = esquemaIncidencia.safeParse(req.body);
      if (!r.success) return res.status(400).json({ error: "Pon un título y cuéntanos qué pasa" });
      const inc = await motor.abrirIncidencia({ agenciaId: idAg(req), usuario: req.usuario!, ...r.data });
      res.json(inc);
    }),
  );
  ag.get(
    "/incidencias/:incId",
    lectura,
    a(async (req, res) => {
      const inc = await motor.incidencias.porId(String(req.params.incId), idAg(req));
      if (!inc) return res.sendStatus(404);
      res.json(inc);
    }),
  );
  ag.post(
    "/incidencias/:incId/mensajes",
    lectura,
    a(async (req, res) => {
      const texto = String(req.body?.texto ?? "").trim();
      if (!texto || texto.length > 5000) return res.status(400).json({ error: "Escribe el mensaje" });
      const inc = await motor.responderIncidenciaAgencia(idAg(req), String(req.params.incId), req.usuario!, texto);
      if (!inc) return res.sendStatus(404);
      res.json(inc);
    }),
  );

  // ---------- Operaciones e informe por comercial ----------

  const mesDe = (req: Request, zona: string) => {
    const m = String(req.query.mes ?? "");
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : fechaLocal(reloj(), zona).slice(0, 7);
  };
  ag.get(
    "/informe",
    admin,
    a(async (req, res) => {
      const ag2 = (await agencias.porId(idAg(req)))!;
      const repo = motor.repo(ag2.id);
      const inf = await informeMensual({ agencia: ag2, repo, comerciales: await repo.comerciales(), mes: mesDe(req, ag2.config.horarioVisitas.zonaHoraria), ahora: reloj() });
      if (req.query.formato === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="informe-${inf.mes}.csv"`);
        return res.send("\ufeff" + informeACsv(inf));
      }
      res.json(inf);
    }),
  );
  // Métricas: lo que SuarEx ha hecho por la agencia en el mes (pestaña Métricas)
  ag.get(
    "/metricas",
    admin,
    a(async (req, res) => {
      const ag2 = (await agencias.porId(idAg(req)))!;
      res.json(await metricasMes({ agencia: ag2, repo: motor.repo(ag2.id), mes: mesDe(req, ag2.config.horarioVisitas.zonaHoraria), ahora: reloj() }));
    }),
  );
  ag.post(
    "/operaciones",
    admin,
    a(async (req, res) => {
      const r = esquemaOperacion.safeParse(req.body);
      if (!r.success) return res.status(400).json({ error: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      const d = r.data;
      const repo = motor.repo(idAg(req));
      const [inmuebles, comerciales] = await Promise.all([repo.inmuebles(), repo.comerciales()]);
      const inm = inmuebles.find((i) => i.ref.toLowerCase() === d.ref.toLowerCase());
      if (!inm) return res.status(400).json({ error: `No existe el piso ${d.ref}` });
      const lead = d.leadId ? await repo.lead(d.leadId) : undefined;
      if (d.leadId && !lead) return res.status(400).json({ error: "Ese cliente no existe" });
      const deLaAgencia = (id: string | null | undefined) => (id && comerciales.some((c) => c.id === id) ? id : null);
      // Por defecto: captador = comercial del piso; vendedor = comercial del cliente
      const captadorId = d.captadorId !== undefined ? deLaAgencia(d.captadorId) : deLaAgencia(inm.comercial);
      const vendedorId = d.vendedorId !== undefined ? deLaAgencia(d.vendedorId) : deLaAgencia(lead?.comercialId);
      const tipo = d.tipo ?? inm.operacion;
      const op = await repo.crearOperacion({ ref: inm.ref, tipo, leadId: lead?.id ?? null, captadorId, vendedorId, precio: d.precio ?? null, fecha: d.fecha, notas: d.notas ?? null });
      if (d.marcarInmueble !== false) await repo.guardarInmueble({ ...inm, estado: tipo === "venta" ? "vendido" : "alquilado" });
      res.json(op);
    }),
  );
  ag.delete(
    "/operaciones/:opId",
    admin,
    a(async (req, res) => {
      const ok = await motor.repo(idAg(req)).quitarOperacion(String(req.params.opId));
      if (!ok) return res.sendStatus(404);
      res.json({ ok: true });
    }),
  );

  ag.put(
    "/config",
    admin,
    a(async (req, res) => {
      const r = esquemaConfig.safeParse(req.body?.config);
      if (!r.success) return res.status(400).json({ error: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      const nombre = String(req.body?.nombre ?? "").trim() || undefined;
      const actual = await agencias.porId(idAg(req));
      if (!actual) return res.sendStatus(404);
      // Sin webhook en el plan, la URL guardada no se toca (se conserva por si vuelve a subir de plan)
      if (!tiene(actual, "webhook")) (r.data as any).crmWebhookUrl = actual.config.crmWebhookUrl ?? "";
      await agencias.actualizar(idAg(req), { nombre, config: r.data as any });
      res.json({ ok: true });
    }),
  );
  ag.put(
    "/comerciales/:comercialId/calendario-externo",
    admin,
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      const c = (await repo.comerciales()).find((x) => x.id === String(req.params.comercialId));
      if (!c) return res.sendStatus(404);
      let url: string;
      try {
        url = normalizarUrlCalendario(String(req.body?.url ?? ""));
        // Se prueba antes de guardar: que se descargue y sea un calendario
        const ics = await (opciones.descargarIcs ?? descargarReal)(url);
        franjasOcupadas(ics, reloj(), new Date(reloj().getTime() + 86_400_000), "Europe/Madrid");
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      await repo.guardarCalendarioExterno(c.id, url);
      const ag2 = (await agencias.porId(idAg(req)))!;
      const [r] = await motor.refrescarCalendarios(ag2, { soloComercial: c.id, forzar: true });
      res.json({ ok: true, franjas: r?.franjas ?? 0 });
    }),
  );
  ag.delete(
    "/comerciales/:comercialId/calendario-externo",
    admin,
    a(async (req, res) => {
      const ok = await motor.repo(idAg(req)).guardarCalendarioExterno(String(req.params.comercialId), null);
      if (!ok) return res.sendStatus(404);
      res.json({ ok: true });
    }),
  );
  ag.put(
    "/buzon",
    admin,
    a(async (req, res) => {
      const usuario = String(req.body?.usuario ?? "").trim().toLowerCase();
      const contrasena = String(req.body?.contrasena ?? "").replace(/\s+/g, ""); // Google la enseña en grupos de 4
      const host = String(req.body?.servidor ?? "").trim() || servidorPorDefecto(usuario);
      const puerto = Number(req.body?.puerto ?? 993) || 993;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(usuario) || !contrasena) return res.status(400).json({ error: "Faltan el email y la contraseña de aplicación" });
      if (!host) return res.status(400).json({ error: "Indica el servidor IMAP de tu correo (por ejemplo imap.hostinger.com)" });
      if (!/^[a-z0-9.-]+$/i.test(host) || !puertoImapValido(puerto)) return res.status(400).json({ error: "Servidor o puerto no válidos (IMAP usa el 993 o el 143)" });
      const cred = { host, puerto, usuario, contrasena };
      try {
        await (opciones.imap ?? imapReal).probar(cred);
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      await agencias.guardarBuzon(idAg(req), cred);
      // Fija desde dónde empezar: solo se leerán los correos que lleguen a partir de ahora
      await motor.revisarBuzon(idAg(req), true).catch(() => {});
      res.json({ ok: true, usuario, servidor: host });
    }),
  );
  ag.post(
    "/buzon/revisar",
    admin,
    a(async (req, res) => {
      try {
        const r = await motor.revisarBuzon(idAg(req), true);
        if (!r) return res.status(400).json({ error: "No hay ningún buzón conectado" });
        res.json(r);
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    }),
  );
  ag.delete(
    "/buzon",
    admin,
    a(async (req, res) => {
      await agencias.guardarBuzon(idAg(req), null);
      res.json({ ok: true });
    }),
  );
  ag.put(
    "/whatsapp",
    admin,
    a(async (req, res) => {
      const { phoneNumberId, token, wabaId } = req.body ?? {};
      if (!phoneNumberId || !token) return res.status(400).json({ error: "Faltan el phone number id y el token" });
      const otra = await agencias.porNumeroWhatsApp(String(phoneNumberId));
      if (otra && otra.id !== idAg(req)) return res.status(409).json({ error: "Ese número ya está en otra agencia" });
      const waba = String(wabaId ?? "").trim();
      if (waba && !/^\d{5,30}$/.test(waba)) return res.status(400).json({ error: "El ID de la cuenta de WhatsApp Business son solo números" });
      const cred = { phoneNumberId: String(phoneNumberId).trim(), token: String(token).trim(), ...(waba ? { wabaId: waba } : {}) };
      let meta;
      try {
        meta = await canales.comprobarWhatsApp(cred);
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      await agencias.guardarWhatsApp(idAg(req), cred);
      res.json({ ok: true, ...meta });
    }),
  );
  ag.delete(
    "/whatsapp",
    admin,
    a(async (req, res) => {
      await agencias.guardarWhatsApp(idAg(req), null);
      res.json({ ok: true });
    }),
  );
  // Alta del número con Embedded Signup: la ventana de Meta devuelve un código, el número y la WABA
  ag.get(
    "/whatsapp/registro",
    admin,
    a(async (_req, res) => {
      const { appId, configId, appSecret, apiVersion } = entorno.whatsapp;
      res.json({ disponible: Boolean(appId && configId && appSecret), appId, configId, version: apiVersion });
    }),
  );
  ag.post(
    "/whatsapp/registro",
    admin,
    a(async (req, res) => {
      const codigo = String(req.body?.codigo ?? "").trim();
      const phoneNumberId = String(req.body?.phoneNumberId ?? "").trim();
      const wabaId = String(req.body?.wabaId ?? "").trim();
      if (!codigo || !/^\d{5,30}$/.test(phoneNumberId) || !/^\d{5,30}$/.test(wabaId)) {
        return res.status(400).json({ error: "La ventana de Meta no devolvió el número y la cuenta. Vuelve a intentarlo y termina todos los pasos." });
      }
      // compartido: la agencia sigue usando el número en la app WhatsApp Business (coexistencia)
      const modo = req.body?.modo === "compartido" ? "compartido" : "independiente";
      const otra = await agencias.porNumeroWhatsApp(phoneNumberId);
      if (otra && otra.id !== idAg(req)) return res.status(409).json({ error: "Ese número ya está en otra agencia" });
      try {
        const token = await canales.canjearCodigoMeta(codigo);
        if (modo === "compartido") {
          // El número ya está registrado en la app del móvil: no se registra con PIN
          const cred = { phoneNumberId, wabaId, token };
          await canales.suscribirApp(cred);
          const meta = await canales.comprobarWhatsApp(cred);
          await agencias.guardarWhatsApp(idAg(req), cred, "compartido");
          // La agenda solo se puede pedir una vez y en las 24 h siguientes: se pide ya
          let agenda = true;
          await canales.sincronizarContactosApp(cred).catch(async (e) => {
            agenda = false;
            await motor.fallo(idAg(req), "whatsapp-agenda", "No se ha podido traer la agenda del WhatsApp compartido", `${(e as Error).message}. Hay 24 h desde el alta para pedirla; si pasa el plazo, hay que desconectar y volver a conectar el número.`);
          });
          return res.json({ ok: true, ...meta, modo, agenda });
        }
        const pin = String(crypto.randomInt(100000, 1000000));
        const cred = { phoneNumberId, wabaId, token, pin };
        await canales.suscribirApp(cred);
        // Si el número ya estaba registrado en la Cloud API, Meta lo rechaza: no es un fallo
        await canales.registrarNumero(cred, pin).catch((e) => console.warn("[whatsapp] register:", (e as Error).message));
        const meta = await canales.comprobarWhatsApp(cred);
        await agencias.guardarWhatsApp(idAg(req), cred);
        res.json({ ok: true, ...meta, modo });
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
      }
    }),
  );
  // Agenda del WhatsApp compartido: contactos personales (el asistente no les contesta) y los que
  // llegan de la agenda del móvil sin clasificar
  ag.get(
    "/whatsapp/contactos",
    admin,
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      res.json({ contactos: await repo.contactosWhatsApp(), porRevisar: await repo.listaPorRevisar() });
    }),
  );
  const telefonoValido = (t: unknown) => typeof t === "string" && /^\d{6,20}$/.test(normalizarTelefono(t));
  ag.post(
    "/whatsapp/contactos/clasificar",
    admin,
    a(async (req, res) => {
      const lista = (v: unknown) => (Array.isArray(v) ? v.filter(telefonoValido).slice(0, 5000).map((telefono) => ({ telefono: String(telefono) })) : []);
      const repo = motor.repo(idAg(req));
      await repo.clasificarContactosWhatsApp(lista(req.body?.personales), "personal");
      await repo.clasificarContactosWhatsApp(lista(req.body?.clientes), "cliente");
      res.json({ ok: true, pendientes: await repo.contarContactosPendientes() });
    }),
  );
  ag.post(
    "/whatsapp/contactos",
    admin,
    a(async (req, res) => {
      const { telefono, nombre } = req.body ?? {};
      if (!telefonoValido(telefono)) return res.status(400).json({ error: "Escribe un teléfono válido, con prefijo si no es español" });
      await motor.repo(idAg(req)).clasificarContactosWhatsApp([{ telefono, nombre: typeof nombre === "string" ? nombre.slice(0, 120) : null }], "personal");
      res.json({ ok: true });
    }),
  );
  // «Por revisar»: números desconocidos que no van de inmuebles o a los que contestó el dueño
  ag.post(
    "/whatsapp/por-revisar/:telefono/cliente",
    admin,
    a(async (req, res) => {
      const lead = await motor.porRevisarACliente(idAg(req), String(req.params.telefono));
      if (!lead) return res.sendStatus(404);
      res.json({ ok: true, leadId: lead.id });
    }),
  );
  ag.post(
    "/whatsapp/por-revisar/:telefono/personal",
    admin,
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      const p = await repo.quitarPorRevisar(String(req.params.telefono));
      if (!p) return res.sendStatus(404);
      await repo.clasificarContactosWhatsApp([{ telefono: p.telefono, nombre: p.nombre }], "personal", "conversacion");
      res.json({ ok: true });
    }),
  );
  ag.delete(
    "/whatsapp/contactos/:telefono",
    admin,
    a(async (req, res) => {
      const ok = await motor.repo(idAg(req)).quitarContactoWhatsApp(String(req.params.telefono));
      if (!ok) return res.sendStatus(404);
      res.json({ ok: true });
    }),
  );

  // Plantillas de mensaje en la cuenta de WhatsApp Business de la agencia
  const credPlantillas = async (req: Request, res: Response) => {
    const cred = await agencias.credencialesWhatsApp(idAg(req));
    if (!cred) {
      res.status(409).json({ error: "Conecta primero el número de WhatsApp" });
      return null;
    }
    if (!cred.wabaId) {
      res.status(409).json({ error: "Falta el ID de la cuenta de WhatsApp Business. Vuelve a conectar el número con «Conectar con Meta» o añádelo en el formulario." });
      return null;
    }
    return cred;
  };
  ag.get(
    "/whatsapp/plantillas",
    admin,
    a(async (req, res) => {
      const cred = await credPlantillas(req, res);
      if (!cred) return;
      let meta;
      try {
        meta = await canales.listarPlantillas(cred);
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      // Las aprobadas en Meta que la app aún no conoce pasan a estar disponibles para enviarlas
      const ag0 = (await agencias.porId(idAg(req)))!;
      const locales = { ...ag0.config.whatsapp.plantillas };
      const nuevas = meta.filter((p) => p.estado === "APPROVED" && p.texto && !(p.nombre in locales));
      if (nuevas.length) {
        for (const p of nuevas) locales[p.nombre] = p.texto;
        await agencias.actualizar(ag0.id, { config: { ...ag0.config, whatsapp: { ...ag0.config.whatsapp, plantillas: locales } } });
      }
      const enMeta = new Map(meta.map((p) => [p.nombre, p]));
      res.json({
        meta,
        app: Object.entries(locales).map(([nombre, texto]) => ({ nombre, texto, estado: enMeta.get(nombre)?.estado ?? null, categoria: categoriaPorDefecto(nombre) })),
        importadas: nuevas.map((p) => p.nombre),
      });
    }),
  );
  ag.post(
    "/whatsapp/plantillas",
    admin,
    a(async (req, res) => {
      const cred = await credPlantillas(req, res);
      if (!cred) return;
      const nombre = String(req.body?.nombre ?? "").trim();
      const texto = String(req.body?.texto ?? "").trim();
      const categoria = req.body?.categoria === "MARKETING" ? "MARKETING" : "UTILITY";
      if (!canales.nombrePlantillaValido(nombre)) return res.status(400).json({ error: "El nombre solo puede llevar minúsculas, números y guiones bajos (por ejemplo: aviso_visita)" });
      if (!texto || texto.length > 1024) return res.status(400).json({ error: "El texto es obligatorio y como mucho de 1024 caracteres" });
      if (/^\s*\{\{\d+\}\}|\{\{\d+\}\}\s*$/.test(texto)) return res.status(400).json({ error: "Meta no admite plantillas que empiecen o terminen con una variable {{n}}" });
      let r;
      try {
        r = await canales.crearPlantilla(cred, { nombre, texto, categoria });
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      const ag0 = (await agencias.porId(idAg(req)))!;
      await agencias.actualizar(ag0.id, { config: { ...ag0.config, whatsapp: { ...ag0.config.whatsapp, plantillas: { ...ag0.config.whatsapp.plantillas, [nombre]: texto } } } });
      res.json({ ok: true, ...r });
    }),
  );
  ag.delete(
    "/whatsapp/plantillas/:nombre",
    admin,
    a(async (req, res) => {
      const nombre = String(req.params.nombre);
      if (!canales.nombrePlantillaValido(nombre)) return res.status(400).json({ error: "Nombre de plantilla no válido" });
      const ag0 = (await agencias.porId(idAg(req)))!;
      const enUso = [ag0.config.whatsapp.plantillaPrimerContacto, ag0.config.seguimientos.plantillaFueraDeVentana].includes(nombre);
      // soloApp: la plantilla no está en Meta (nunca se envió o ya se borró allí); solo se quita de la app
      const soloApp = req.query.soloApp === "1";
      if (soloApp && enUso) {
        return res.status(409).json({ error: "El asistente usa esta plantilla en los seguimientos o en el primer contacto. Cambia esa opción en Configuración antes de quitarla." });
      }
      if (!soloApp) {
        const cred = await credPlantillas(req, res);
        if (!cred) return;
        try {
          await canales.borrarPlantilla(cred, nombre);
        } catch (e) {
          return res.status(400).json({ error: (e as Error).message });
        }
      }
      // Las que usa el asistente se quedan en la app para poder volver a enviarlas a Meta
      if (!enUso && nombre in ag0.config.whatsapp.plantillas) {
        const { [nombre]: _quitada, ...resto } = ag0.config.whatsapp.plantillas;
        await agencias.actualizar(ag0.id, { config: { ...ag0.config, whatsapp: { ...ag0.config.whatsapp, plantillas: resto } } });
      }
      res.json({ ok: true, quitadaDeLaApp: !enUso });
    }),
  );
  ag.put(
    "/telegram",
    admin,
    a(async (req, res) => {
      const token = String(req.body?.token ?? "").trim();
      if (!/^\d+:[\w-]{20,}$/.test(token)) return res.status(400).json({ error: "Eso no parece un token de bot. Cópialo entero desde @BotFather (números, dos puntos y letras)." });
      if (!entorno.urlBase.startsWith("https://")) return res.status(400).json({ error: "Telegram solo envía mensajes a direcciones https. Configura URL_BASE con https." });
      let bot;
      try {
        bot = await canales.comprobarTelegram(token);
        const anterior = await agencias.credencialesTelegram(idAg(req));
        const secreto = anterior?.token === token ? anterior.secreto : tokenAleatorio(24);
        await canales.configurarWebhookTelegram(token, `${entorno.urlBase}/webhooks/telegram/${secreto}`, secreto);
        await agencias.guardarTelegram(idAg(req), { token, secreto, bot: bot.bot });
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      res.json({ ok: true, bot: bot.bot, nombre: bot.nombre, enlace: `https://t.me/${bot.bot}` });
    }),
  );
  ag.delete(
    "/telegram",
    admin,
    a(async (req, res) => {
      const cred = await agencias.credencialesTelegram(idAg(req));
      if (cred) await canales.quitarWebhookTelegram(cred.token).catch((e) => console.warn("[telegram] deleteWebhook:", (e as Error).message));
      await agencias.guardarTelegram(idAg(req), null);
      res.json({ ok: true });
    }),
  );
  // Facebook Messenger e Instagram: la agencia entra con Facebook, elige su página y queda conectada
  // (con la cuenta de Instagram profesional vinculada a esa página, si la tiene)
  ag.get(
    "/meta-social",
    admin,
    a(async (_req, res) => {
      const { appId, appSecret, apiVersion, loginConfigId } = entorno.whatsapp;
      res.json({ disponible: Boolean(appId && appSecret), appId, configId: loginConfigId || null, permisos: canales.PERMISOS_PAGINA, version: apiVersion });
    }),
  );
  /** Con el token del inicio de sesión: las páginas que se pueden conectar. Si hay una sola, se conecta ya. */
  ag.post(
    "/meta-social",
    admin,
    a(async (req, res) => {
      const tokenCorto = String(req.body?.token ?? "").trim();
      const paginaId = String(req.body?.paginaId ?? "").trim();
      if (!tokenCorto) return res.status(400).json({ error: "Falta el inicio de sesión de Facebook. Vuelve a pulsar «Conectar Facebook e Instagram»." });
      if (paginaId && !/^\d{5,30}$/.test(paginaId)) return res.status(400).json({ error: "Página no válida" });
      let paginas: canales.PaginaMeta[];
      try {
        paginas = await canales.paginasMeta(await canales.tokenLargoMeta(tokenCorto));
      } catch (e) {
        return res.status(400).json({ error: `Meta no ha dado acceso a las páginas: ${(e as Error).message}` });
      }
      if (!paginas.length) {
        return res.status(400).json({ error: "No has dado acceso a ninguna página de Facebook. Vuelve a intentarlo y marca la página de la agencia (y su cuenta de Instagram)." });
      }
      const elegida = paginaId ? paginas.find((p) => p.id === paginaId) : paginas.length === 1 ? paginas[0] : undefined;
      if (!elegida) {
        if (paginaId) return res.status(400).json({ error: "No tienes acceso a esa página" });
        return res.json({ elegir: paginas.map((p) => ({ id: p.id, nombre: p.nombre, instagram: p.instagramUsuario })) });
      }
      const otra = await agencias.conPaginaMeta(elegida.id, elegida.instagramId);
      if (otra && otra.id !== idAg(req)) return res.status(409).json({ error: "Esa página o su cuenta de Instagram ya está conectada en otra agencia" });
      const cred = { paginaId: elegida.id, token: elegida.token, instagramId: elegida.instagramId };
      try {
        await canales.suscribirPagina(cred);
      } catch (e) {
        return res.status(400).json({ error: `Meta no deja recibir los mensajes de la página: ${(e as Error).message}` });
      }
      const anterior = await agencias.credencialesPaginaMeta(idAg(req));
      if (anterior && anterior.paginaId !== elegida.id) await canales.desuscribirPagina(anterior).catch((e) => console.warn("[meta-social] unsubscribe:", (e as Error).message));
      await agencias.guardarPaginaMeta(idAg(req), { paginaId: elegida.id, nombre: elegida.nombre, token: elegida.token, instagramId: elegida.instagramId, instagramUsuario: elegida.instagramUsuario });
      await motor.arreglado(idAg(req), "meta-social");
      res.json({ ok: true, pagina: elegida.nombre, instagram: elegida.instagramUsuario });
    }),
  );
  ag.delete(
    "/meta-social",
    admin,
    a(async (req, res) => {
      const cred = await agencias.credencialesPaginaMeta(idAg(req));
      if (cred) await canales.desuscribirPagina(cred).catch((e) => console.warn("[meta-social] unsubscribe:", (e as Error).message));
      await agencias.guardarPaginaMeta(idAg(req), null);
      res.json({ ok: true });
    }),
  );
  ag.post("/email/regenerar", admin, a(async (req, res) => res.json(await agencias.regenerarEmailToken(idAg(req)))));

  // Inmuebles
  ag.post(
    "/inmuebles/importar",
    admin,
    a(async (req, res) => {
      const csv = String(req.body?.csv ?? "");
      if (!csv.trim()) return res.status(400).json({ error: "El archivo está vacío" });
      if (csv.length > 2_000_000) return res.status(400).json({ error: "El archivo es demasiado grande (máximo 2 MB)" });
      const repo = motor.repo(idAg(req));
      const r = filasAInmuebles(csv, await repo.comerciales());
      const existentes = new Set((await repo.inmuebles()).map((i) => i.ref));
      const nuevos = r.inmuebles.filter((i: { ref: string }) => !existentes.has(i.ref)).length;
      let propuestas = 0;
      if (req.body?.aplicar === true && r.inmuebles.length) {
        const antes = new Map((await repo.inmuebles()).map((i) => [i.ref, i]));
        for (const i of r.inmuebles) await repo.guardarInmueble(i as Inmueble);
        for (const i of r.inmuebles) propuestas += (await motor.cruzarInmueble(idAg(req), antes.get(i.ref), i as Inmueble)).length;
      }
      res.json({ validos: r.inmuebles.length, nuevos, actualizados: r.inmuebles.length - nuevos, errores: r.errores, columnasIgnoradas: r.columnasIgnoradas, aplicado: req.body?.aplicar === true, propuestas });
    }),
  );
  // Importación desde InmoPC: cartera activa (con fotos) y demandas como contactos
  const descargarFoto = opciones.descargarFoto ?? (async (url: string) => {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "error" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  });
  ag.post(
    "/importar/inmopc",
    admin,
    a(async (req, res) => {
      const datos = req.body?.datos;
      if (!datos || typeof datos !== "object" || (!Array.isArray(datos.inmuebles) && !Array.isArray(datos.demandas))) {
        return res.status(400).json({ error: "El archivo no es una exportación de InmoPC" });
      }
      const agenciaId = idAg(req);
      const repo = motor.repo(agenciaId);
      const r = convertirInmopc(datos, await repo.comerciales());
      const actuales = await repo.inmuebles();
      const existentes = new Map(actuales.map((i) => [i.ref, i]));
      const porTelefono = new Map((await repo.leads(5000)).filter((l) => l.telefono).map((l) => [normalizarTelefono(l.telefono!), l]));
      const contactosNuevos = r.contactos.filter((c) => !porTelefono.has(normalizarTelefono(c.telefono)));
      // A los que ya estaban (de una importación anterior) se les añaden sus demandas si aún no tienen búsquedas guardadas
      const sinBusquedas = r.contactos
        .map((c) => ({ c, lead: porTelefono.get(normalizarTelefono(c.telefono)) }))
        .filter((x): x is { c: (typeof r.contactos)[number]; lead: Lead } => !!x.lead && !x.lead.busquedas?.length && x.c.busquedas.length > 0);
      const conFotos = Object.keys(r.fotos).filter((ref) => !(existentes.get(ref)?.fotos?.length));
      const resumen = {
        inmuebles: r.inmuebles.length,
        nuevos: r.inmuebles.filter((i) => !existentes.has(i.ref)).length,
        actualizados: r.inmuebles.filter((i) => existentes.has(i.ref)).length,
        contactos: contactosNuevos.length,
        contactosYaExistentes: r.contactos.length - contactosNuevos.length,
        busquedas: contactosNuevos.reduce((n, c) => n + c.busquedas.length, 0) + sinBusquedas.reduce((n, x) => n + x.c.busquedas.length, 0),
        demandasDescartadas: r.descartadas,
        inmueblesConFotos: conFotos.length,
        fotos: conFotos.reduce((s, ref) => s + r.fotos[ref].length, 0),
        errores: r.errores,
        aplicado: req.body?.aplicar === true,
        propuestas: 0,
      };
      if (req.body?.aplicar !== true) return res.json(resumen);

      for (const i of r.inmuebles) await repo.guardarInmueble(i as Inmueble);
      // Los contactos entran ya cualificados y sin mensajes: el asistente no les escribe solo
      // (no hay seguimientos sin conversación) y las oportunidades las aprueba una persona.
      for (const c of contactosNuevos) {
        const lead = await repo.crearLead({ nombre: c.nombre, telefono: c.telefono, canal: "whatsapp", origen: "inmopc", inmuebleRef: c.inmuebleRef ?? null });
        await repo.actualizarLead(lead.id, { cualificacion: c.cualificacion, notas: c.notas, estado: "cualificado", busquedas: c.busquedas });
      }
      for (const { c, lead } of sinBusquedas) await repo.actualizarLead(lead.id, { busquedas: c.busquedas });
      // Oportunidades: solo para los pisos que entran nuevos o cambian, igual que al importar un CSV
      for (const i of r.inmuebles) resumen.propuestas += (await motor.cruzarInmueble(agenciaId, existentes.get(i.ref), i as Inmueble)).length;
      res.json(resumen);

      // Las fotos se descargan después de responder: son cientos y tardan unos minutos
      void (async () => {
        let bajadas = 0;
        for (const ref of conFotos) {
          for (const url of r.fotos[ref]) {
            if (!esFotoInmopc(url)) continue;
            try {
              const datosFoto = await descargarFoto(url);
              const foto = leerFoto(`data:image/jpeg;base64,${datosFoto.toString("base64")}`, 1536 * 1024);
              const id = await repo.anadirFoto(ref, foto);
              if (typeof id === "string") bajadas++;
              else break;
            } catch (e) {
              console.warn(`[inmopc] foto ${ref}:`, (e as Error).message);
            }
          }
        }
        console.log(`[inmopc] ${bajadas} fotos importadas en la agencia ${agenciaId}`);
      })();
    }),
  );
  ag.get(
    "/inmuebles/exportar.csv",
    lectura,
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="inmuebles.csv"' });
      res.send(inmueblesACsv((await repo.inmuebles()) as any, await repo.comerciales()));
    }),
  );
  ag.put(
    "/inmuebles/:ref",
    admin,
    a(async (req, res) => {
      const r = esquemaInmueble.safeParse({ ...req.body, ref: req.params.ref });
      if (!r.success) return res.status(400).json({ error: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      const repo = motor.repo(idAg(req));
      if (!(await repo.comerciales()).some((c) => c.id === r.data.comercial)) return res.status(400).json({ error: "El comercial no es de esta agencia" });
      const antes = (await repo.inmuebles()).find((i) => i.ref === r.data.ref);
      await repo.guardarInmueble(r.data as Inmueble);
      const propuestas = await motor.cruzarInmueble(idAg(req), antes, r.data as Inmueble);
      res.json({ ok: true, propuestas: propuestas.length });
    }),
  );
  ag.post(
    "/inmuebles/:ref/fotos",
    admin,
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      const ref = String(req.params.ref);
      if (!(await repo.inmuebles()).some((i) => i.ref === ref)) return res.status(404).json({ error: "No existe ese inmueble" });
      let foto;
      try {
        foto = leerFoto(String(req.body?.foto ?? ""), 1536 * 1024);
      } catch (e) {
        return res.status(400).json({ error: (e as Error).message });
      }
      const id = await repo.anadirFoto(ref, foto);
      if (typeof id !== "string") return res.status(400).json(id);
      res.json({ id });
    }),
  );
  ag.put(
    "/inmuebles/:ref/fotos",
    admin,
    a(async (req, res) => {
      const orden = Array.isArray(req.body?.orden) ? req.body.orden.map(String) : null;
      if (!orden) return res.status(400).json({ error: "Falta el orden de las fotos" });
      res.json({ fotos: await motor.repo(idAg(req)).ordenarFotos(String(req.params.ref), orden) });
    }),
  );
  ag.delete(
    "/inmuebles/:ref/fotos/:id",
    admin,
    a(async (req, res) => {
      const ok = await motor.repo(idAg(req)).borrarFoto(String(req.params.ref), String(req.params.id));
      res.status(ok ? 200 : 404).json({ ok });
    }),
  );

  // Cruce de la cartera con lo que buscan los contactos
  ag.post(
    "/inmuebles/:ref/cruzar",
    lectura,
    requierePlan("oportunidades"),
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      const [inmuebles, leads] = await Promise.all([repo.inmuebles(), repo.leads(500)]);
      const i = inmuebles.find((x) => x.ref === String(req.params.ref));
      if (!i) return res.status(404).json({ error: "No existe ese inmueble" });
      if (i.estado !== "disponible") return res.status(400).json({ error: `Está ${i.estado}: solo se cruzan los inmuebles disponibles` });
      await motor.cruzarInmueble(idAg(req), undefined, i, "manual");
      const pendientes = (await repo.propuestas("pendiente")).filter((p) => p.ref === i.ref);
      const enviadas = (await repo.propuestas("enviada")).filter((p) => p.ref === i.ref);
      res.json({ propuestas: await conBorrador(idAg(req), pendientes, leads, inmuebles), yaEnviadas: new Set(enviadas.map((p) => p.leadId)).size });
    }),
  );
  ag.get(
    "/leads/:leadId/encajan",
    lectura,
    requierePlan("oportunidades"),
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      const lead = await repo.lead(String(req.params.leadId));
      if (!lead) return res.sendStatus(404);
      const [inmuebles, propuestas] = await Promise.all([repo.inmuebles(), repo.propuestas()]);
      const suyas = propuestas.filter((p) => p.leadId === lead.id);
      res.json(
        queLeEncaja(lead, inmuebles, 4).map(({ inmueble: i, r }) => ({
          ref: i.ref,
          titulo: i.titulo,
          precio: i.precio,
          operacion: i.operacion,
          barrio: i.barrio,
          foto: i.fotos?.[0] ?? null,
          puntos: r.puntos,
          razones: r.razones,
          propuesta: suyas.find((p) => p.ref === i.ref && p.estado !== "descartada") ?? null,
        })),
      );
    }),
  );
  ag.post(
    "/propuestas",
    lectura,
    requierePlan("oportunidades"),
    a(async (req, res) => {
      const repo = motor.repo(idAg(req));
      const leadId = String(req.body?.leadId ?? "");
      const ref = String(req.body?.ref ?? "");
      const [lead, inmuebles, leads] = await Promise.all([repo.lead(leadId), repo.inmuebles(), repo.leads(500)]);
      const i = inmuebles.find((x) => x.ref === ref);
      if (!lead || !i) return res.status(404).json({ error: "No existe ese contacto o ese inmueble" });
      if (i.estado !== "disponible") return res.status(400).json({ error: `El inmueble está ${i.estado}` });
      const encaje = queLeEncaja(lead, [i, ...inmuebles.filter((x) => x.ref !== ref)], 50).find((x) => x.inmueble.ref === ref)?.r;
      await repo.crearPropuesta({ leadId, ref, motivo: "manual", puntos: encaje?.puntos ?? 0, razones: encaje?.razones ?? ["Elegido por el equipo"], precio: i.precio });
      const p = (await repo.propuestas("pendiente")).find((x) => x.leadId === leadId && x.ref === ref);
      if (!p) return res.status(409).json({ error: "Ya se le envió este inmueble a ese precio" });
      const [conTexto] = await conBorrador(idAg(req), [p], leads, inmuebles);
      res.json(conTexto);
    }),
  );
  ag.post(
    "/propuestas/:id/enviar",
    lectura,
    a(async (req, res) => {
      try {
        await motor.enviarPropuesta(idAg(req), String(req.params.id), String(req.body?.texto ?? ""), req.usuario!.nombre);
        res.json({ ok: true });
      } catch (e) {
        if (e instanceof ErrorDePlan) return sinPlan(res, e.funcion);
        res.status(400).json({ error: (e as Error).message });
      }
    }),
  );
  ag.post(
    "/propuestas/:id/descartar",
    lectura,
    a(async (req, res) => {
      const ok = await motor.repo(idAg(req)).resolverPropuesta(String(req.params.id), "descartada", req.usuario!.nombre);
      res.status(ok ? 200 : 404).json({ ok });
    }),
  );
  ag.delete(
    "/inmuebles/:ref",
    admin,
    a(async (req, res) => {
      await motor.repo(idAg(req)).borrarInmueble(String(req.params.ref));
      res.json({ ok: true });
    }),
  );

  // Equipo
  ag.post(
    "/comerciales",
    admin,
    a(async (req, res) => {
      const r = esquemaComercial.safeParse(req.body);
      if (!r.success) return res.status(400).json({ error: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      res.json({ id: await motor.repo(idAg(req)).guardarComercial(r.data) });
    }),
  );
  ag.put(
    "/comerciales/:id",
    admin,
    a(async (req, res) => {
      const r = esquemaComercial.safeParse(req.body);
      if (!r.success) return res.status(400).json({ error: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      const repo = motor.repo(idAg(req));
      if (!(await repo.comerciales()).some((c) => c.id === req.params.id)) return res.sendStatus(404);
      await repo.guardarComercial({ ...r.data, id: String(req.params.id) });
      res.json({ ok: true });
    }),
  );
  ag.post(
    "/comerciales/:id/calendario",
    admin,
    a(async (req, res) => {
      const token = await motor.repo(idAg(req)).tokenCalendario(String(req.params.id), req.body?.nuevo === true);
      if (!token) return res.sendStatus(404);
      res.json({ url: `${entorno.urlBase}/calendario/${token}.ics` });
    }),
  );
  ag.post(
    "/visitas/:id/cancelar",
    lectura,
    a(async (req, res) => {
      const v = await motor.repo(idAg(req)).cancelarVisita(String(req.params.id));
      if (!v) return res.sendStatus(404);
      const canal = (await motor.repo(idAg(req)).lead(v.leadId))?.canal ?? "whatsapp";
      await motor.repo(idAg(req)).anadirMensaje(v.leadId, { de: "sistema", canal, texto: `Visita a ${v.ref} cancelada desde el panel por ${req.usuario!.nombre}. Avisa al contacto si hace falta.` });
      res.json({ ok: true });
    }),
  );
  // Cambiar el día y la hora de una visita (lo hablan el comercial y el cliente)
  ag.put(
    "/visitas/:id",
    lectura,
    a(async (req, res) => {
      const inicio = new Date(String(req.body?.inicio ?? ""));
      if (Number.isNaN(inicio.getTime())) return res.status(400).json({ error: "Pon el día y la hora" });
      if (inicio.getTime() < reloj().getTime()) return res.status(400).json({ error: "La nueva hora ya ha pasado" });
      const agencia = (await agencias.porId(idAg(req)))!;
      const repo = motor.repo(agencia.id);
      const r = await repo.reprogramarVisita(String(req.params.id), inicio);
      if (!r) return res.sendStatus(404);
      if ("error" in r) return res.status(409).json({ error: r.error });
      const zona = agencia.config.horarioVisitas.zonaHoraria;
      const cuando = legible(new Date(r.ahora.inicio), zona);
      await repo.anadirMensaje(r.ahora.leadId, {
        de: "sistema",
        canal: (await repo.lead(r.ahora.leadId))?.canal ?? "whatsapp",
        texto: `Visita a ${r.ahora.ref} cambiada al ${cuando} por ${req.usuario!.nombre}. Avisa al contacto si aún no lo sabe.`,
      });
      const lead = await repo.lead(r.ahora.leadId);
      await repo.crearAviso({
        comercialId: r.ahora.comercialId,
        leadId: r.ahora.leadId,
        tipo: "visita",
        urgencia: "normal",
        texto: `Visita cambiada: ${lead?.nombre ?? "contacto"} · ${r.ahora.ref} · ahora el ${cuando} (antes el ${legible(new Date(r.antes.inicio), zona)})`,
      });
      res.json(r.ahora);
    }),
  );
  // Cómo fue la visita: hecha o el cliente no vino (null lo desmarca)
  ag.post(
    "/visitas/:id/resultado",
    lectura,
    a(async (req, res) => {
      const resultado = req.body?.resultado ?? null;
      if (![null, "hecha", "no_vino"].includes(resultado)) return res.status(400).json({ error: "Resultado no válido" });
      const repo = motor.repo(idAg(req));
      const v = (await repo.visitas()).find((x) => x.id === String(req.params.id));
      if (!v) return res.sendStatus(404);
      if (resultado && Date.parse(v.inicio) > reloj().getTime()) return res.status(400).json({ error: "La visita aún no ha empezado" });
      res.json(await repo.marcarResultadoVisita(v.id, resultado));
    }),
  );
  ag.get("/usuarios", admin, a(async (req, res) => res.json(await usuarios.deAgencia(idAg(req)))));
  ag.post(
    "/usuarios",
    admin,
    a(async (req, res) => {
      const { email, nombre, contrasena = "", rol = "comercial", comercialId = null } = req.body ?? {};
      if (!["admin", "comercial"].includes(rol)) return res.status(400).json({ error: "Rol no válido" });
      // Límite de usuarios del plan. Al bajar de plan no se quita a nadie: solo no se crean más.
      const x = (await agencias.porId(idAg(req)))!;
      const p = planDe(x);
      if ((await cuantosUsuarios(x.id)) >= p.maxUsuarios) {
        const siguiente = Object.values(PLANES).find((q) => q.maxUsuarios > p.maxUsuarios);
        return res.status(409).json({
          error: `Tu plan ${p.nombre} incluye hasta ${p.maxUsuarios} usuarios.${siguiente ? ` Para añadir más, pasa a ${siguiente.nombre}.` : " Si necesitas más, escríbenos."}`,
          ...(siguiente ? { planNecesario: siguiente.id } : {}),
        });
      }
      if (comercialId && !(await motor.repo(idAg(req)).comerciales()).some((c) => c.id === comercialId)) return res.status(400).json({ error: "El comercial no es de esta agencia" });
      // Sin contraseña: se le invita por email para que la ponga él (nadie más la conoce)
      const invitar = !String(contrasena);
      try {
        const u = await usuarios.crear({ email, nombre, contrasena: invitar ? tokenAleatorio() + tokenAleatorio() : contrasena, rol, agenciaId: idAg(req), comercialId });
        const invitacion = invitar ? await enviarInvitacion(u.id, req.usuario!.nombre) : null;
        res.json({ ...u, invitacion });
      } catch (e) {
        res.status(400).json({ error: /unique|duplicate/i.test((e as Error).message) ? "Ya existe un usuario con ese email" : (e as Error).message });
      }
    }),
  );
  // Manda al usuario un enlace para poner su contraseña (si la olvidó o no le llegó la invitación)
  ag.post(
    "/usuarios/:id/enlace",
    admin,
    a(async (req, res) => {
      const u = (await usuarios.deAgencia(idAg(req))).find((x) => x.id === req.params.id);
      if (!u) return res.sendStatus(404);
      res.json(await enviarInvitacion(u.id, req.usuario!.nombre));
    }),
  );
  async function enviarInvitacion(usuarioId: string, quien: string) {
    const u = (await usuarios.porId(usuarioId))!;
    const ag = u.agenciaId ? await agencias.porId(u.agenciaId) : undefined;
    const token = await usuarios.crearEnlaceContrasena(u.id, "invitacion", 72, reloj());
    const enlace = `${entorno.urlBase}/contrasena#${token}`;
    // Sin email configurado en la instalación, el enlace se le da al administrador para que se lo pase
    if (!opciones.correo && !entorno.email.activo) return { enviada: false, error: "El envío de emails no está configurado: pásale tú este enlace (caduca en 3 días)", enlace };
    const r = await correo({
      para: u.email,
      asunto: `Tu acceso al panel de ${ag?.nombre ?? entorno.suarex.nombreComercial}`,
      nombreRemitente: ag ? `Asistente de ${ag.nombre}` : entorno.suarex.nombreComercial,
      texto: [
        `Hola, ${u.nombre}:`,
        "",
        `${quien} te ha dado acceso al panel${ag ? ` de ${ag.nombre}` : ""}, donde ves los contactos que atiende el asistente, la agenda de visitas y los avisos.`,
        "",
        "Para entrar, pon tu contraseña en este enlace:",
        "",
        enlace,
        "",
        `Caduca en 3 días. Después entrarás en ${entorno.urlBase}/entrar con ${u.email} y tu contraseña.`,
      ].join("\n"),
    }).catch((e: Error) => ({ error: e.message }));
    if (r && "error" in r) return { enviada: false, error: `No se pudo enviar el email: ${r.error}` };
    return { enviada: true };
  }
  ag.delete(
    "/usuarios/:id",
    admin,
    a(async (req, res) => {
      if (req.params.id === req.usuario!.id) return res.status(400).json({ error: "No puedes borrarte a ti mismo" });
      await usuarios.borrar(idAg(req), String(req.params.id));
      res.json({ ok: true });
    }),
  );

  // ---------- Panel ----------

  const publico = path.join(process.cwd(), "public");
  // Política de privacidad pública de cada agencia (el asistente la enlaza en su primer mensaje)
  app.get(
    "/privacidad/:slug",
    a(async (req, res) => {
      const ag = await agencias.porSlug(String(req.params.slug));
      if (!ag) return res.sendStatus(404);
      res.type("html").send(paginaPrivacidad(ag, { canales: { whatsapp: ag.tieneWhatsapp, telegram: ag.tieneTelegram, messenger: Boolean(ag.metaPagina), instagram: Boolean(ag.metaPagina?.instagramId) } }));
    }),
  );

  app.get("/salud", a(async (_req, res) => {
    await db.query("select 1");
    res.json({ ok: true });
  }));
  app.get("/", (_req, res) => res.redirect("/app"));
  app.get("/app", (_req, res) => res.sendFile(path.join(publico, "app.html")));
  app.get("/entrar", (_req, res) => res.sendFile(path.join(publico, "entrar.html")));
  app.get("/contrasena", (_req, res) => res.sendFile(path.join(publico, "contrasena.html")));
  // Panel de SuarEx: las páginas no están en /public. Solo se sirven al superadmin con sesión (y
  // con el segundo paso para el panel en sí). Para cualquier otro, /admin no existe (404).
  const paginas = path.join(path.dirname(fileURLToPath(import.meta.url)), "paginas");
  const cabecerasAdmin = {
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "X-Robots-Tag": "noindex, nofollow",
  };
  const paginaAdmin = (archivo: string, soloVerificado: boolean) =>
    a(async (req, res) => {
      const u = await usuarios.usuarioDeSesion(leerCookie(req, COOKIE)).catch(() => undefined);
      const vale = u?.rol === "superadmin" && ipPermitida(req) && (!soloVerificado || esSuperadminVerificado(u));
      if (!vale) {
        if (u) void registro.anotar(req, "acceso_denegado", { usuarioId: u.id, email: u.email, detalle: { ruta: req.path, rol: u.rol } });
        return res.status(404).type("text").send("Not found");
      }
      res.set(cabecerasAdmin);
      // Sin el segundo paso, en /admin solo se puede activar
      const elegido = archivo === "admin.html" && !esSuperadminVerificado(u) ? "admin-dos-pasos.html" : archivo;
      res.sendFile(path.join(paginas, elegido));
    });
  app.get("/admin", paginaAdmin("admin.html", false));
  app.get("/admin/panel.js", paginaAdmin("admin.js", true));
  app.get("/admin/dos-pasos.js", paginaAdmin("admin-dos-pasos.js", false));
  app.get("/admin.html", (_req, res) => res.status(404).type("text").send("Not found"));
  app.use(express.static(publico, { index: false }));

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[api]", err);
    res.status(500).json({ error: "Error interno" });
  });

  return { app, motor, agencias, usuarios };
}

export function metricas(leads: Lead[], visitas: number) {
  const tiempos = leads
    .map((l) => {
      const primero = l.mensajes.find((m) => m.de === "lead");
      const resp = l.mensajes.find((m) => (m.de === "agente" || m.de === "comercial") && primero && m.en >= primero.en);
      return primero && resp ? (Date.parse(resp.en) - Date.parse(primero.en)) / 1000 : null;
    })
    .filter((x): x is number => x !== null);
  return {
    leads: leads.length,
    respuestaMediaSegundos: tiempos.length ? Math.round(tiempos.reduce((s, x) => s + x, 0) / tiempos.length) : null,
    cualificados: leads.filter((l) => l.temperatura || ["cualificado", "visita_agendada"].includes(l.estado)).length,
    visitas,
    calientes: leads.filter((l) => l.temperatura === "caliente").length,
  };
}

/**
 * Política de contenido de las páginas: scripts solo propios y el SDK de Meta (botón «Conectar con
 * Meta» de WhatsApp, que abre sus ventanas e iframes en facebook.com). Estilos en línea sí, porque
 * el panel los usa en atributos style; no permiten ejecutar código.
 */
export const CSP_PANEL = [
  "default-src 'self'",
  "script-src 'self' https://connect.facebook.net",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.facebook.com https://*.fbcdn.net",
  "font-src 'self'",
  "connect-src 'self' https://*.facebook.com https://*.facebook.net",
  "frame-src https://*.facebook.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Categoría que se propone al publicar en Meta una plantilla de la app. */
function categoriaPorDefecto(nombre: string): "UTILITY" | "MARKETING" {
  return /novedad|primer_contacto|promo|oferta/.test(nombre) ? "MARKETING" : "UTILITY";
}
