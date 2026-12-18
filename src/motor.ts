import { Agente, conConsumo, type LlamadaModelo } from "./agente.js";
import type { Contexto } from "./herramientas.js";
import { REF_VALORACION } from "./herramientas.js";
import type { Agencia, Aviso, Canal, Inmueble, Lead, PropuestaCruce, Usuario } from "./tipos.js";
import { CANALES_VENTANA_24H } from "./tipos.js";
import { normalizarTelefono, Repo } from "./repo.js";
import type { Db } from "./db/index.js";
import { Agencias } from "./agencias.js";
import { entorno } from "./config.js";
import * as canales from "./canales.js";
import { esEmailDePortal, leerEmailPortal, type LeadPortal } from "./portal.js";
import { leerAvisoConIA, portalDelEmail, type LecturaPortal } from "./portalIA.js";
import { imapReal, leerDireccionDe, MAXIMO_POR_VUELTA, type ClienteBuzon } from "./buzon.js";
import type { EmailEntrante } from "./emailEntrante.js";
import { descargarReal, franjasOcupadas, type DescargarIcs } from "./calendarioExterno.js";
import { diaYHora, fechaLocal, finDelDia } from "./tiempo.js";
import { CONSERVACION_MESES_POR_DEFECTO } from "./legal.js";
import { construirResumen } from "./resumen.js";
import { Usuarios } from "./auth.js";
import { AsistenteInterno } from "./interno.js";
import { Incidencias, type Incidencia, type TipoIncidencia } from "./incidencias.js";
import { aQuienLeEncaja, cruzables, motivoDeCambio, textoPropuesta } from "./cruce.js";
import { formatoPrecio } from "./prompt.js";
import { PLANES, planMinimo, tiene } from "./planes.js";
import { urlPrivacidad } from "./legal.js";

/** Plantilla de WhatsApp para proponer un piso pasadas las 24 h: {{1}} nombre, {{2}} el piso, {{3}} precio y zona. */
export const PLANTILLA_NOVEDAD = "novedad_inmueble";
/** Plantilla para preguntar qué le pareció la visita pasadas 24 h: {{1}} nombre, {{2}} el piso. */
const PLANTILLA_OPINION = "opinion_visita";

export const urlFoto = (id: string) => `${entorno.urlBase}/fotos/${id}.jpg`;

const VENTANA_24H_MS = 24 * 3_600_000;

type Ctx = Contexto & { cred: canales.CredWhatsApp | null; tg: string | null; meta: canales.CredPaginaMeta | null };

/** Messenger e Instagram: como WhatsApp, solo dejan contestar en las 24 h siguientes al último mensaje, pero sin plantillas. */
const esSocial = (c: Canal): c is canales.CanalSocial => c === "messenger" || c === "instagram";
const NOMBRE_SOCIAL: Record<canales.CanalSocial, string> = { messenger: "Messenger", instagram: "Instagram" };
/** Id del contacto en Messenger o Instagram. */
const idSocial = (lead: Lead, c: canales.CanalSocial) => (c === "instagram" ? lead.instagramId : lead.messengerId);

/** El webhook de eventos solo se llama si el plan lo incluye. */
const urlWebhook = (a: Agencia) => (tiene(a, "webhook") ? a.config.crmWebhookUrl : undefined);

/**
 * Orquesta todas las agencias: entrada de mensajes, cola por contacto, envíos
 * por canal, seguimientos y paso a persona. Cada operación carga el contexto
 * fresco de su agencia (configuración, equipo, inmuebles y credenciales).
 */
export class Motor {
  private colas = new Map<string, Promise<unknown>>();
  private pendientes = new Map<string, { agenciaId: string; textos: string[]; archivos: ArchivoParaModelo[] }>();
  private temporizadores = new Map<string, NodeJS.Timeout>();
  private intervalo: NodeJS.Timeout | null = null;
  /**
   * WhatsApp compartido: primeros mensajes de números desconocidos que la IA no sabe si van de
   * inmuebles («hola» a secas). Se esperan unos minutos por si el dueño contesta desde el móvil.
   */
  private dudosos = new Map<string, { mensajes: Parameters<Motor["recibirWhatsApp"]>[1][]; temporizador: NodeJS.Timeout }>();
  /** Cuánto se espera a un mensaje dudoso antes de que conteste el asistente (10 minutos). */
  esperaDudosoMs = 10 * 60_000;
  private agencias: Agencias;
  private usuarios: Usuarios;
  private interno: AsistenteInterno;
  readonly incidencias: Incidencias;

  constructor(
    private db: Db,
    private llamar: LlamadaModelo,
    private opciones: { agruparMs: number; ahora: () => Date; correo?: typeof canales.enviarEmail; imap?: ClienteBuzon; descargarIcs?: DescargarIcs } = { agruparMs: entorno.agruparMs, ahora: () => new Date() },
  ) {
    this.agencias = new Agencias(db);
    this.usuarios = new Usuarios(db);
    this.interno = new AsistenteInterno(db, llamar);
    this.incidencias = new Incidencias(db, () => this.opciones.ahora());
  }

  // ---------- Incidencias hacia SuarEx ----------

  private async emailsSuperadmin(): Promise<string[]> {
    const filas = await this.db.query("select email from usuarios where rol = 'superadmin'");
    return filas.map((f) => f.email);
  }

  private async avisarASuarex(inc: Incidencia, asunto: string, texto: string) {
    const para = await this.emailsSuperadmin();
    if (!para.length) return;
    await this.correo({
      para: para.join(", "),
      asunto,
      texto: `${texto}\n\nAgencia: ${inc.agenciaNombre ?? inc.agenciaId}\nAbrir: ${entorno.urlBase}/admin#incidencia=${inc.id}`,
      nombreRemitente: "SuarEx · incidencias",
    }).catch((e) => console.error("[incidencias]", (e as Error).message));
  }

  /** Una persona de la agencia abre una incidencia (panel o Telegram). Se avisa a SuarEx por email. */
  async abrirIncidencia(d: { agenciaId: string; usuario: Usuario | null; tipo: Exclude<TipoIncidencia, "automatica">; titulo: string; texto: string; contexto?: Record<string, unknown> }) {
    const agencia = await this.agencias.porId(d.agenciaId);
    // Estado de las integraciones en ese momento: ahorra preguntarlo
    const comerciales = await this.repo(d.agenciaId).comerciales();
    const contexto = {
      ...d.contexto,
      rol: d.usuario?.rol,
      whatsapp: agencia?.tieneWhatsapp ?? false,
      telegram: agencia?.tieneTelegram ?? false,
      buzon: agencia?.buzon ? { error: agencia.buzon.error, revisado: agencia.buzon.revisado } : null,
      calendariosConError: comerciales.filter((c) => c.calendario?.error).map((c) => c.nombre),
    };
    const inc = await this.incidencias.abrir({ agenciaId: d.agenciaId, autorId: d.usuario?.id ?? null, autor: d.usuario?.nombre ?? null, tipo: d.tipo, titulo: d.titulo, texto: d.texto, contexto });
    const tipo = { fallo: "Fallo", duda: "Duda", peticion: "Petición" }[d.tipo];
    await this.avisarASuarex(inc, `[${tipo}] ${agencia?.nombre ?? ""}: ${d.titulo}`, `${d.usuario?.nombre ?? "Alguien"} ha abierto una incidencia.\n\n${d.texto}`);
    return inc;
  }

  /** La agencia añade un mensaje a su incidencia: se reabre si estaba resuelta y se avisa a SuarEx. */
  async responderIncidenciaAgencia(agenciaId: string, id: string, usuario: Usuario, texto: string) {
    const inc = await this.incidencias.porId(id, agenciaId);
    if (!inc) return undefined;
    await this.incidencias.anadirMensaje(id, { de: "agencia", autor: usuario.nombre, texto });
    if (inc.estado === "resuelta") await this.incidencias.cambiarEstado(id, "abierta");
    await this.avisarASuarex(inc, `Re: ${inc.titulo}`, `${usuario.nombre} ha respondido:\n\n${texto}`);
    return this.incidencias.porId(id, agenciaId);
  }

  /** SuarEx responde: se avisa por email a quien la abrió (o a los administradores, si la abrió la app). */
  async responderIncidenciaSuarex(id: string, usuario: Usuario, texto: string, estado?: Incidencia["estado"]) {
    const inc = await this.incidencias.porId(id);
    if (!inc) return undefined;
    await this.incidencias.anadirMensaje(id, { de: "suarex", autor: usuario.nombre, texto });
    const nuevo = estado ?? (inc.estado === "abierta" ? "en_curso" : inc.estado);
    if (nuevo !== inc.estado) await this.incidencias.cambiarEstado(id, nuevo);
    const filas = inc.autorId
      ? await this.db.query("select email from usuarios where id = $1", [inc.autorId])
      : await this.db.query("select email from usuarios where agencia_id = $1 and rol = 'admin'", [inc.agenciaId]);
    const para = filas.map((f) => f.email);
    if (para.length) {
      const estadoTxt = { abierta: "abierta", en_curso: "en curso", resuelta: "resuelta" }[nuevo];
      await this.correo({
        para: para.join(", "),
        asunto: `Re: ${inc.titulo}`,
        texto: `SuarEx ha respondido a tu incidencia (estado: ${estadoTxt}):\n\n${texto}\n\nVerla y responder: ${entorno.urlBase}/app?agencia=${inc.agenciaId}#ayuda`,
        nombreRemitente: "SuarEx · soporte",
      }).catch((e) => console.error("[incidencias]", (e as Error).message));
    }
    return this.incidencias.porId(id);
  }

  /** Fallo detectado por la app: abre (una sola vez) una incidencia automática y avisa a SuarEx. */
  async fallo(agenciaId: string, clave: string, titulo: string, detalle: string) {
    try {
      const { incidencia, nueva } = await this.incidencias.automatica(agenciaId, clave, titulo, detalle);
      if (nueva) await this.avisarASuarex(incidencia, `[Automática] ${incidencia.agenciaNombre ?? ""}: ${titulo}`, detalle);
    } catch (e) {
      console.error("[incidencias]", (e as Error).message);
    }
  }

  async arreglado(agenciaId: string, clave: string) {
    await this.incidencias.resolverAutomatica(agenciaId, clave).catch((e) => console.error("[incidencias]", (e as Error).message));
  }

  private get correo() {
    return this.opciones.correo ?? canales.enviarEmail;
  }

  repo(agenciaId: string) {
    const r = new Repo(this.db, agenciaId);
    r.reloj = this.opciones.ahora;
    r.alAviso = (a) => {
      const envio = this.notificarAviso(agenciaId, a).catch((e) => console.error("[aviso por email]", (e as Error).message));
      this.enCurso.add(envio);
      envio.finally(() => this.enCurso.delete(envio));
    };
    return r;
  }

  private enCurso = new Set<Promise<unknown>>();

  /**
   * Cada aviso llega también por email: al comercial del contacto, o a los administradores
   * de la agencia si no hay comercial con email. Lleva el enlace directo a la conversación.
   */
  private async notificarAviso(agenciaId: string, a: Aviso) {
    const agencia = await this.agencias.porId(agenciaId);
    if (!agencia) return;
    const repo = new Repo(this.db, agenciaId);
    const [comerciales, lead] = await Promise.all([repo.comerciales(), repo.lead(a.leadId)]);
    const comercial = comerciales.find((c) => c.id === a.comercialId);
    let para = comercial?.email ? [comercial.email] : [];
    if (!para.length) {
      const admins = await this.db.query("select email from usuarios where agencia_id = $1 and rol = 'admin'", [agenciaId]);
      para = admins.map((f) => f.email);
    }
    const tipo = { resumen: "Nuevo contacto", visita: "Visita agendada", humano: "Te necesita", captacion: "Captación: propietario", queja: "Queja de un cliente", privacidad: "Petición de privacidad" }[a.tipo];
    const quien = lead?.nombre ?? lead?.telefono ?? lead?.email ?? "un contacto";
    const lineas = [
      a.texto,
      "",
      `Contacto: ${[lead?.nombre, lead?.telefono, lead?.email].filter(Boolean).join(" · ") || "–"}`,
      lead?.inmuebleRef ? `Inmueble: ${lead.inmuebleRef}` : "",
      "",
      `Abrir la conversación: ${entorno.urlBase}/app?agencia=${agenciaId}&lead=${a.leadId}`,
    ].filter((l, i, arr) => l !== "" || arr[i - 1] !== "");
    // También por Telegram a quien lo tenga vinculado (al momento, en el móvil)
    const chats = await this.usuarios.chatsParaAviso(agenciaId, a.comercialId);
    if (chats.length) {
      const tg = await this.agencias.credencialesTelegram(agenciaId);
      const textoTg = [
        `${a.urgencia === "alta" ? "⚠ " : ""}*${tipo}: ${quien}*`,
        a.texto,
        `Contacto: ${[lead?.nombre, lead?.telefono, lead?.email].filter(Boolean).join(" · ") || "–"}${lead?.inmuebleRef ? ` · ${lead.inmuebleRef}` : ""}`,
        "Pregúntame por este contacto o ábrelo en el panel.",
      ].join("\n");
      for (const chat of chats) {
        await canales.telegramTexto(tg?.token ?? null, chat, textoTg).catch((e) => console.error("[aviso por telegram]", (e as Error).message));
      }
    }
    if (!para.length) return;
    await this.correo({
      para: para.join(", "),
      asunto: `${a.urgencia === "alta" ? "⚠ " : ""}${tipo}: ${quien}`,
      texto: lineas.join("\n"),
      nombreRemitente: `Asistente de ${agencia.nombre}`,
    });
  }

  private async contexto(agenciaId: string): Promise<Ctx> {
    const agencia = await this.agencias.porId(agenciaId);
    if (!agencia) throw new Error(`Agencia ${agenciaId} no existe`);
    const repo = this.repo(agenciaId);
    const [comerciales, inmuebles, cred, tg, meta] = await Promise.all([
      repo.comerciales(),
      repo.inmuebles(),
      this.agencias.credencialesWhatsApp(agenciaId),
      this.agencias.credencialesTelegram(agenciaId),
      this.agencias.credencialesPaginaMeta(agenciaId),
    ]);
    return {
      agencia,
      comerciales,
      inmuebles,
      repo,
      cred,
      tg: tg?.token ?? null,
      meta,
      ahora: this.opciones.ahora,
      alNotificar: (evento, datos) => canales.notificarCrm(urlWebhook(agencia), evento, datos),
      refrescarCalendario: (comercialId) => this.refrescarCalendarios(agencia, { soloComercial: comercialId, edadMaxMs: 2 * 60_000 }).then(() => {}),
      enviarFotos: (lead, i, ids) => this.enviarFotos({ agencia, repo, cred, tg: tg?.token ?? null, meta }, lead, i, ids),
    };
  }

  /** Fotos del inmueble por el canal del contacto. En email no se adjuntan: el modelo pone los enlaces en su respuesta. */
  private async enviarFotos(ctx: Pick<Ctx, "agencia" | "repo" | "cred" | "tg" | "meta">, lead: Lead, i: Inmueble, ids: string[]): Promise<Record<string, unknown>> {
    const urls = ids.map(urlFoto);
    const pie = `${i.titulo} (${i.ref})`;
    let idExterno: string | undefined;
    if (lead.canal === "email") {
      return { enviadas: 0, enlaces: urls, instruccion: "Pon estos enlaces en tu respuesta, uno por línea." };
    }
    if (lead.canal === "whatsapp") {
      if (!lead.telefono) throw new Error("El contacto no tiene teléfono");
      if (this.fueraDeVentana(lead)) throw new Error("Han pasado más de 24 h desde su último WhatsApp: ahora no se pueden enviar fotos");
      for (const [n, u] of urls.entries()) {
        const r = await canales.whatsappImagen(ctx.cred, lead.telefono, u, n === 0 ? pie : undefined);
        idExterno ??= canales.idEnviado(r);
      }
    } else if (esSocial(lead.canal)) {
      const destino = idSocial(lead, lead.canal);
      if (!destino) throw new Error(`El contacto no tiene chat de ${NOMBRE_SOCIAL[lead.canal]}`);
      if (this.fueraDeVentana(lead)) throw new Error(`Han pasado más de 24 h desde su último mensaje por ${NOMBRE_SOCIAL[lead.canal]}: ahora no se pueden enviar fotos`);
      for (const u of urls) {
        const r = await canales.socialImagen(ctx.meta, destino, u);
        idExterno ??= canales.idEnviadoSocial(r);
      }
    } else {
      if (!lead.telegramChatId) throw new Error("El contacto no tiene chat de Telegram");
      await canales.telegramFotos(ctx.tg, lead.telegramChatId, urls, pie);
    }
    await ctx.repo.anadirMensaje(lead.id, {
      de: "agente",
      canal: lead.canal,
      texto: `${ids.length === 1 ? "1 foto" : `${ids.length} fotos`} de ${i.titulo} (${i.ref})`,
      adjuntos: ids.map((id) => ({ tipo: "foto" as const, id })),
      idExterno,
    });
    return { enviadas: ids.length, resultado: "Fotos enviadas. Coméntalas en una frase, sin repetir enlaces." };
  }

  // ---------- Cruce de la cartera con los contactos ----------

  /**
   * Tras guardar un inmueble: si es nuevo, baja de precio o vuelve a estar libre, deja preparada
   * una propuesta para cada contacto al que le encaja. No envía nada: lo decide el equipo.
   */
  async cruzarInmueble(agenciaId: string, antes: Inmueble | undefined, despues: Inmueble, motivoForzado?: PropuestaCruce["motivo"]) {
    const motivo = motivoForzado ?? motivoDeCambio(antes, despues);
    if (!motivo) return [];
    // Oportunidades (cruce de cartera con demanda): solo en el plan que las incluye
    const ag = await this.agencias.porId(agenciaId);
    if (!ag || !tiene(ag, "oportunidades")) return [];
    const repo = this.repo(agenciaId);
    const [leads, inmuebles, operaciones, ya] = await Promise.all([repo.leads(500), repo.inmuebles(), repo.operaciones(), repo.yaPropuestos()]);
    const actual = inmuebles.find((i) => i.ref === despues.ref) ?? despues;
    const cerrados = new Set(operaciones.map((o) => o.leadId).filter((x): x is string => !!x));
    const creadas: PropuestaCruce[] = [];
    for (const { lead, r } of aQuienLeEncaja(actual, cruzables(leads, cerrados), inmuebles, motivo)) {
      // Lo que ya se le propuso no se repite, salvo que ahora sea más barato
      if (motivo !== "bajada" && motivo !== "manual" && ya.has(`${lead.id}|${actual.ref}`)) continue;
      const p = await repo.crearPropuesta({ leadId: lead.id, ref: actual.ref, motivo, puntos: r.puntos, razones: r.razones, precio: actual.precio });
      if (p) creadas.push(p);
    }
    return creadas;
  }

  /** Texto que se propone enviar y si, por WhatsApp, solo se puede mandar la plantilla aprobada. */
  async borradorPropuesta(agenciaId: string, p: PropuestaCruce, lead: Lead, inmuebles: Inmueble[]) {
    const ag = (await this.agencias.porId(agenciaId))!;
    const i = inmuebles.find((x) => x.ref === p.ref);
    if (!i) return null;
    const soloPlantilla = lead.canal === "whatsapp" && this.fueraDeVentana(lead);
    const hayPlantilla = Boolean(ag.config.whatsapp.plantillas[PLANTILLA_NOVEDAD]);
    const texto = soloPlantilla
      ? hayPlantilla ? canales.rellenarPlantilla(ag.config.whatsapp.plantillas[PLANTILLA_NOVEDAD], this.parametrosNovedad(lead, i)) : ""
      : textoPropuesta({ nombre: lead.nombre, asistente: ag.config.asistente.nombre, agencia: ag.nombre, motivo: p.motivo, inmueble: i, esSuPiso: lead.inmuebleRef === i.ref });
    return { texto, soloPlantilla, sinPlantilla: soloPlantilla && !hayPlantilla };
  }

  private parametrosNovedad(lead: Lead, i: Inmueble) {
    return [lead.nombre?.split(" ")[0] ?? "", i.titulo, [formatoPrecio(i), i.barrio].filter(Boolean).join(", ")];
  }

  /** Envía la propuesta al contacto (con el texto que haya dejado el equipo) y la anota para el asistente. */
  async enviarPropuesta(agenciaId: string, id: string, texto: string, quien: string) {
    const ctx = await this.contexto(agenciaId);
    // Al bajar de plan, las oportunidades pendientes se quedan como están, pero no se envían
    if (!tiene(ctx.agencia, "oportunidades")) throw new ErrorDePlan("oportunidades");
    const p = await ctx.repo.propuesta(id);
    if (!p || p.estado !== "pendiente") throw new Error("Esta propuesta ya no está pendiente");
    const lead = await ctx.repo.lead(p.leadId);
    if (!lead) throw new Error("El contacto ya no existe");
    if (lead.estado === "descartado") throw new Error("Este contacto está descartado o pidió no recibir más mensajes");
    const i = ctx.inmuebles.find((x) => x.ref === p.ref);
    if (!i) throw new Error(`El inmueble ${p.ref} ya no está en la cartera`);
    if (i.estado !== "disponible") throw new Error(`El inmueble ${p.ref} ya no está disponible`);
    texto = texto.trim();
    await this.encolar(lead.id, async () => {
      let enviado = texto;
      if (esSocial(lead.canal) && this.fueraDeVentana(lead)) {
        throw new Error(`Han pasado más de 24 h desde su último mensaje por ${NOMBRE_SOCIAL[lead.canal]} y Meta ya no deja escribirle por ahí. Llámale o escríbele por otra vía.`);
      }
      if (lead.canal === "whatsapp" && this.fueraDeVentana(lead)) {
        if (!ctx.agencia.config.whatsapp.plantillas[PLANTILLA_NOVEDAD]) {
          throw new Error(`Han pasado más de 24 h desde su último WhatsApp. Para escribirle hace falta la plantilla «${PLANTILLA_NOVEDAD}» aprobada en Meta.`);
        }
        const parametros = this.parametrosNovedad(lead, i);
        const r = await canales.whatsappPlantilla(ctx.cred, lead.telefono!, PLANTILLA_NOVEDAD, parametros);
        enviado = canales.rellenarPlantilla(ctx.agencia.config.whatsapp.plantillas[PLANTILLA_NOVEDAD], parametros);
        await ctx.repo.anadirMensaje(lead.id, { de: "comercial", canal: "whatsapp", texto: enviado, plantilla: PLANTILLA_NOVEDAD, idExterno: canales.idEnviado(r) });
      } else {
        if (!texto) throw new Error("Escribe el mensaje");
        if (texto.length > 2000) throw new Error("El mensaje es demasiado largo");
        await this.enviar(ctx, lead.id, texto, lead.canal, "comercial");
      }
      await ctx.repo.anadirHistorial(
        lead.id,
        { role: "user", content: [{ type: "text", text: `[Evento interno: ${quien}, de la agencia, le ha enviado al contacto un piso que le encaja, ${i.ref} (${i.titulo}, ${formatoPrecio(i)}): «${enviado}»]` }] },
        { role: "assistant", content: [{ type: "text", text: `(Anotado. Si responde, sigo con ${i.ref}.)` }] },
      );
    });
    await ctx.repo.resolverPropuesta(id, "enviada", quien);
  }

  // ---------- Calendarios externos de los comerciales ----------

  /**
   * Lee el calendario externo (Google, Outlook…) de los comerciales que lo tengan conectado y guarda
   * sus franjas ocupadas. Por defecto, solo los que no se han leído en los últimos 10 minutos.
   */
  async refrescarCalendarios(a: Agencia, o: { soloComercial?: string; edadMaxMs?: number; forzar?: boolean } = {}) {
    const repo = this.repo(a.id);
    const ahora = this.opciones.ahora();
    const edad = o.edadMaxMs ?? 10 * 60_000;
    const zona = a.config.horarioVisitas.zonaHoraria;
    const desde = new Date(ahora.getTime() - 86_400_000);
    const hasta = new Date(ahora.getTime() + (Math.min(a.config.horarioVisitas.diasVista, 60) + 2) * 86_400_000);
    const descargar = this.opciones.descargarIcs ?? descargarReal;
    const res: { comercialId: string; franjas?: number; error?: string }[] = [];
    for (const c of await repo.calendariosExternos()) {
      if (o.soloComercial && c.comercialId !== o.soloComercial) continue;
      if (!o.forzar && c.revisado && ahora.getTime() - c.revisado.getTime() < edad) continue;
      try {
        const franjas = franjasOcupadas(await descargar(c.url), desde, hasta, zona);
        await repo.anotarCalendarioExterno(c.comercialId, { franjas, error: null });
        await this.arreglado(a.id, `calendario:${c.comercialId}`);
        res.push({ comercialId: c.comercialId, franjas: franjas.length });
      } catch (e) {
        // Se conservan las últimas franjas conocidas: mejor eso que ofrecer huecos que quizá no lo son
        await repo.anotarCalendarioExterno(c.comercialId, { error: (e as Error).message });
        const nombre = (await repo.comerciales()).find((x) => x.id === c.comercialId)?.nombre ?? "un comercial";
        await this.fallo(a.id, `calendario:${c.comercialId}`, `El calendario de ${nombre} no se puede leer`, (e as Error).message);
        res.push({ comercialId: c.comercialId, error: (e as Error).message });
      }
    }
    return res;
  }

  /** Ejecuta el trabajo de un mismo contacto en orden, sin solapar turnos. */
  private encolar<T>(leadId: string, trabajo: () => Promise<T>): Promise<T> {
    const previa = this.colas.get(leadId) ?? Promise.resolve();
    const siguiente = previa.then(trabajo, trabajo);
    const limpia = siguiente.catch(() => undefined);
    this.colas.set(leadId, limpia);
    limpia.then(() => {
      if (this.colas.get(leadId) === limpia) this.colas.delete(leadId);
    });
    return siguiente;
  }

  /** Espera a que termine todo lo pendiente (tests y apagado ordenado). */
  async esperar() {
    for (const t of this.temporizadores.values()) clearTimeout(t);
    const ids = [...this.temporizadores.keys()];
    this.temporizadores.clear();
    await Promise.all(ids.map((id) => this.procesar(id)));
    while (this.colas.size || this.enCurso.size) await Promise.all([...this.colas.values(), ...this.enCurso]);
  }

  // ---------- Entradas ----------

  /** true la primera vez que llega esta clave (id de Meta o de Telegram); false si es un reintento repetido. */
  async primeraVez(clave: string) {
    const filas = await this.db.query("insert into entrantes_vistos (clave, en) values ($1, $2) on conflict (clave) do nothing returning clave", [clave, this.opciones.ahora()]);
    return filas.length > 0;
  }

  /** WhatsApp avisa de cómo va un mensaje enviado. Si no se entregó, se marca en el chat y se avisa al comercial. */
  async estadoWhatsApp(agenciaId: string, e: { idMeta: string; estado: string; error?: string }) {
    if (e.estado !== "failed") return;
    const repo = this.repo(agenciaId);
    const motivo = e.error ?? "WhatsApp no ha dado el motivo";
    const m = await repo.marcarNoEntregado(e.idMeta, motivo);
    if (!m) return;
    const lead = await repo.lead(m.leadId);
    await repo.crearAviso({
      comercialId: lead?.comercialId,
      leadId: m.leadId,
      tipo: "humano",
      urgencia: "alta",
      texto: `WhatsApp no ha entregado un mensaje a ${lead?.nombre ?? "un contacto"} (${motivo}). Contacta tú por otra vía.`,
    });
  }

  /**
   * Descarga y guarda la foto o el documento que manda el contacto. Devuelve el adjunto para el
   * chat y, si el modelo lo puede leer (imagen o PDF), los bytes para el turno. Si falla, se sigue
   * con una nota para que el asistente lo sepa.
   */
  private async recogerArchivo(
    agenciaId: string,
    leadId: string,
    archivo: { mime: string; nombre?: string },
    descargar: () => Promise<{ datos: Buffer; mime: string }>,
  ): Promise<{ adjunto?: { tipo: "archivo"; id: string; mime: string; nombre?: string | null }; paraModelo?: ArchivoParaModelo; nota?: string }> {
    try {
      const { datos, mime: mimeReal } = await descargar();
      const mime = (mimeReal || archivo.mime).toLowerCase();
      const id = await this.repo(agenciaId).guardarArchivo(leadId, { tipo: mime, nombre: archivo.nombre, datos });
      const adjunto = { tipo: "archivo" as const, id, mime, nombre: archivo.nombre ?? null };
      if (IMAGENES_MODELO.includes(mime) && datos.length <= MAX_IMAGEN_MODELO) return { adjunto, paraModelo: { mime, base64: datos.toString("base64") } };
      if (mime === "application/pdf" && datos.length <= MAX_PDF_MODELO) return { adjunto, paraModelo: { mime, base64: datos.toString("base64"), nombre: archivo.nombre } };
      return { adjunto, nota: " [Este archivo no lo puedes abrir tú; el equipo lo ve en el panel.]" };
    } catch (err) {
      console.error("[archivos]", (err as Error).message);
      return { nota: " [No se ha podido descargar el archivo. Pídele que lo reenvíe o que te cuente qué es.]" };
    }
  }

  /**
   * Mensaje que entra por WhatsApp. Con el número compartido con la app del móvil, lo que escribe un
   * contacto personal (o uno de la agenda aún sin clasificar) no se guarda ni se contesta: devuelve null.
   */
  async recibirWhatsApp(agenciaId: string, e: { telefono: string; nombre?: string; texto: string; archivo?: canales.MensajeEntranteWA["archivo"] }): Promise<Lead | null> {
    const repo = this.repo(agenciaId);
    if (await this.esChatPersonal(agenciaId, e.telefono)) return null;
    // Número compartido y alguien que no es cliente todavía: ¿va de inmuebles?
    const ag = await this.agencias.porId(agenciaId);
    if (ag?.whatsappModo === "compartido" && !(await repo.buscarLead({ telefono: e.telefono }, { incluirDescartados: true }))) {
      const contacto = await repo.contactoWhatsApp(e.telefono);
      if (contacto?.estado !== "cliente") {
        const clave = `${agenciaId}:${normalizarTelefono(e.telefono)}`;
        const esperando = this.dudosos.get(clave);
        if (esperando) {
          esperando.mensajes.push(e);
          return null;
        }
        if (await repo.porRevisar(e.telefono)) {
          await repo.anotarPorRevisar({ telefono: e.telefono, nombre: e.nombre, textos: [e.texto], motivo: "personal" });
          return null;
        }
        const tipo = await this.clasificarPrimerMensaje(agenciaId, e.texto);
        if (tipo === "personal") {
          await repo.anotarPorRevisar({ telefono: e.telefono, nombre: e.nombre, textos: [e.texto], motivo: "personal" });
          return null;
        }
        if (tipo === "dudoso") {
          this.dudosos.set(clave, {
            mensajes: [e],
            temporizador: setTimeout(() => {
              const d = this.dudosos.get(clave);
              this.dudosos.delete(clave);
              if (!d) return;
              // Nadie le ha contestado desde el móvil: le atiende el asistente
              (async () => {
                for (const m of d.mensajes) await this.entrarWhatsApp(agenciaId, m);
              })().catch((err) => console.error("[whatsapp dudoso]", err));
            }, this.esperaDudosoMs),
          });
          return null;
        }
      }
    }
    return this.entrarWhatsApp(agenciaId, e);
  }

  /**
   * WhatsApp compartido: la IA mira si el primer mensaje de un número desconocido va de inmuebles.
   * Si el modelo falla, se trata como dudoso (se espera al dueño y luego contesta el asistente).
   */
  private async clasificarPrimerMensaje(agenciaId: string, texto: string): Promise<"inmobiliario" | "personal" | "dudoso"> {
    try {
      const llamar = conConsumo(this.llamar, this.repo(agenciaId));
      const resp = await llamar({
        model: entorno.modeloRapido,
        max_tokens: 10,
        system: [
          {
            type: "text",
            text:
              "Una inmobiliaria usa el mismo número de WhatsApp para sus clientes y para su vida personal. Te llega el primer mensaje de un número que no está en su agenda. " +
              "Responde solo con una palabra: «inmobiliario» si trata de comprar, vender, alquilar, visitar o tasar un inmueble, o de un anuncio o un portal; " +
              "«personal» si claramente no tiene nada que ver (familia, amigos, planes, proveedores, publicidad, bromas); " +
              "«dudoso» si no se puede saber (un saludo a secas, «¿estás?», un audio o una foto sin texto).",
          },
        ],
        messages: [{ role: "user", content: [{ type: "text", text: texto.slice(0, 1000) }] }],
      });
      const r = resp.content
        .map((b: any) => (b.type === "text" ? b.text : ""))
        .join(" ")
        .toLowerCase();
      if (r.includes("inmobiliario")) return "inmobiliario";
      if (r.includes("personal")) return "personal";
      return "dudoso";
    } catch (err) {
      console.error("[whatsapp clasificar]", (err as Error).message);
      return "dudoso";
    }
  }

  /**
   * Lo que escribe el dueño desde la app del móvil (número compartido). Si es a un cliente, se guarda
   * en la conversación y el asistente calla con él el resto del día. Si es a alguien que esperaba
   * por un mensaje dudoso, esa conversación es del dueño y pasa a «Por revisar».
   */
  async ecoWhatsApp(agenciaId: string, e: { telefono: string; texto: string }) {
    const repo = this.repo(agenciaId);
    const clave = `${agenciaId}:${normalizarTelefono(e.telefono)}`;
    const esperando = this.dudosos.get(clave);
    if (esperando) {
      clearTimeout(esperando.temporizador);
      this.dudosos.delete(clave);
      await repo.anotarPorRevisar({ telefono: e.telefono, nombre: esperando.mensajes[0]?.nombre, textos: esperando.mensajes.map((m) => m.texto), motivo: "contestado" });
      return;
    }
    const contacto = await repo.contactoWhatsApp(e.telefono);
    if (contacto?.estado === "personal") return;
    const lead = await repo.buscarLead({ telefono: e.telefono }, { incluirDescartados: true });
    if (!lead) return; // conversación del dueño con alguien que no es cliente: no entra en el CRM
    const ag = await this.agencias.porId(agenciaId);
    const hasta = finDelDia(this.opciones.ahora(), ag?.config.horarioVisitas.zonaHoraria ?? "Europe/Madrid");
    // Lo que el asistente iba a contestar ya no sale: ahora lo lleva el dueño
    clearTimeout(this.temporizadores.get(lead.id));
    this.temporizadores.delete(lead.id);
    this.pendientes.delete(lead.id);
    await repo.anadirMensaje(lead.id, { de: "comercial", canal: "whatsapp", texto: e.texto });
    await repo.actualizarLead(lead.id, { pausaHasta: hasta.toISOString(), ...(lead.borrador ? { borrador: null, borradorEn: null } : {}) });
    await repo.anadirHistorial(
      lead.id,
      { role: "user", content: [{ type: "text", text: `[Evento interno: alguien de la agencia ha escrito al contacto desde el WhatsApp del móvil: «${e.texto.slice(0, 1000)}». Hoy lleva la conversación una persona.]` }] },
      { role: "assistant", content: [{ type: "text", text: "(Anotado.)" }] },
    );
  }

  /** El contacto ya ha pasado los filtros del WhatsApp compartido: entra en el CRM como siempre. */
  private async entrarWhatsApp(agenciaId: string, e: { telefono: string; nombre?: string; texto: string; archivo?: canales.MensajeEntranteWA["archivo"] }): Promise<Lead> {
    const repo = this.repo(agenciaId);
    let lead = await repo.buscarLead({ telefono: e.telefono }, { incluirDescartados: true });
    if (!lead) lead = await repo.crearLead({ canal: "whatsapp", origen: "whatsapp", telefono: e.telefono, nombre: e.nombre });
    else if (lead.canal !== "whatsapp") lead = await repo.actualizarLead(lead.id, { canal: "whatsapp" });
    const a = e.archivo
      ? await this.recogerArchivo(agenciaId, lead.id, e.archivo, async () => {
          const cred = await this.agencias.credencialesWhatsApp(agenciaId);
          if (!cred) throw new Error("WhatsApp no está conectado");
          return canales.descargarMediaWhatsApp(cred, e.archivo!.id);
        })
      : null;
    await repo.anadirMensaje(lead.id, { de: "lead", canal: "whatsapp", texto: e.texto, adjuntos: a?.adjunto ? [a.adjunto] : undefined });
    if (/^\s*(baja|stop)\s*$/i.test(e.texto)) {
      return repo.actualizarLead(lead.id, { estado: "descartado", notas: "Pidió no recibir más mensajes" });
    }
    await this.trasMensajeDelContacto(agenciaId, lead, e.texto + (a?.nota ?? ""), a?.paraModelo);
    return lead;
  }

  /** Un contacto marcado como personal, o de la agenda del móvil sin clasificar si el número es compartido. */
  private async esChatPersonal(agenciaId: string, telefono: string) {
    const c = await this.repo(agenciaId).contactoWhatsApp(telefono);
    if (!c || c.estado === "cliente") return false;
    if (c.estado === "personal") return true;
    // Pendiente: mientras la agencia no lo clasifique, no se le contesta (salvo que ya sea cliente)
    const ag = await this.agencias.porId(agenciaId);
    if (ag?.whatsappModo !== "compartido") return false;
    return !(await this.repo(agenciaId).buscarLead({ telefono }, { incluirDescartados: true }));
  }

  /**
   * Todo lo que llega al bot de la agencia. Si el chat es de alguien del equipo, va al asistente
   * interno; si es un código de vinculación, lo vincula; si no, es un cliente.
   */
  async recibirTelegramEntrante(agenciaId: string, e: canales.MensajeEntranteTG) {
    const crudo = e.crudo?.trim() ?? "";
    const codigo = crudo.match(/^\/start\s+equipo-([A-Za-z0-9]+)$/)?.[1] ?? crudo.match(/^\/vincular\s+([A-Za-z0-9]+)$/i)?.[1];
    if (codigo) {
      const tg = await this.agencias.credencialesTelegram(agenciaId);
      const u = await this.usuarios.vincularTelegram(agenciaId, codigo, e.chatId, this.opciones.ahora());
      const texto = u
        ? `Hola ${u.nombre}, ya estás vinculado. Te avisaré aquí de los contactos y visitas nuevos, y puedes preguntarme cosas como «¿qué visitas tengo mañana?» o «resúmeme a Ana».`
        : "El código no es válido o ha caducado. Genera otro en el panel, en tu nombre (arriba a la derecha) → Mi Telegram.";
      await canales.telegramTexto(tg?.token ?? null, e.chatId, texto);
      return;
    }
    const usuario = await this.usuarios.porTelegram(agenciaId, e.chatId);
    if (usuario) return this.recibirTelegramEquipo(agenciaId, usuario, e);
    return this.recibirTelegram(agenciaId, e);
  }

  /** Mensaje de alguien del equipo al bot: lo atiende el asistente interno y contesta por el mismo chat. */
  async recibirTelegramEquipo(agenciaId: string, usuario: Usuario, e: canales.MensajeEntranteTG) {
    return this.encolar(`interno:${usuario.id}`, async () => {
      const ctx = await this.contexto(agenciaId);
      const crudo = e.crudo?.trim() ?? "";
      let respuesta: string;
      if (/^\/(olvidar|nuevo)$/i.test(crudo)) {
        await this.interno.olvidar(usuario.id);
        respuesta = "Hecho, empezamos de cero.";
      } else if (/^\/(incidencia|soporte)\b/i.test(crudo)) {
        const texto = crudo.replace(/^\/(incidencia|soporte)(@\S+)?\s*/i, "").trim();
        if (texto.length < 5) {
          respuesta = "Escríbelo así: /incidencia y lo que pasa. Por ejemplo: /incidencia No me llegan los avisos de Idealista desde ayer.";
        } else {
          const tipo = /^(duda|pregunta)\b/i.test(texto) ? "duda" : /^(petici[oó]n|propuesta|me gustar[ií]a)\b/i.test(texto) ? "peticion" : "fallo";
          const titulo = texto.split("\n")[0].slice(0, 80);
          const inc = await this.abrirIncidencia({ agenciaId, usuario, tipo, titulo, texto, contexto: { origen: "telegram" } });
          respuesta = `Recibido. He abierto la incidencia «${inc.titulo}» para SuarEx. Te avisaremos por email cuando haya respuesta; también la puedes seguir en el panel, en Ayuda.`;
        }
      } else if (/^\/desvincular$/i.test(crudo)) {
        await this.usuarios.desvincularTelegram(usuario.id);
        await this.interno.olvidar(usuario.id);
        respuesta = "Listo, he desvinculado este chat. Ya no recibirás avisos aquí.";
      } else {
        const texto = /^\/start$/.test(crudo) ? "Hola" : e.texto;
        try {
          respuesta = await this.interno.turno(
            {
              agencia: ctx.agencia,
              usuario,
              comerciales: ctx.comerciales,
              inmuebles: ctx.inmuebles,
              repo: ctx.repo,
              ahora: this.opciones.ahora,
              urlPanel: `${entorno.urlBase}/app?agencia=${agenciaId}`,
              enviarAlContacto: async (leadId, t) => {
                await this.pasarAPersona(agenciaId, leadId);
                await this.responderComoComercial(agenciaId, leadId, t, usuario.nombre);
              },
              tomarConversacion: (leadId) => this.pasarAPersona(agenciaId, leadId).then(() => undefined),
              devolverAlAsistente: (leadId) => this.devolverAlAgente(agenciaId, leadId).then(() => undefined),
            },
            texto,
          );
        } catch (err) {
          console.error(`[interno ${ctx.agencia.slug}]`, (err as Error).message);
          respuesta = "Ahora mismo no puedo contestar. Inténtalo en un rato o míralo en el panel.";
        }
      }
      await canales.telegramTexto(ctx.tg, e.chatId, respuesta);
      return respuesta;
    });
  }

  async recibirTelegram(agenciaId: string, e: { chatId: string; nombre?: string; texto: string; telefono?: string; archivo?: canales.MensajeEntranteTG["archivo"] }) {
    const repo = this.repo(agenciaId);
    let lead = await repo.buscarLead({ telegramChatId: e.chatId }, { incluirDescartados: true });
    if (!lead) lead = await repo.crearLead({ canal: "telegram", origen: "telegram", telegramChatId: e.chatId, nombre: e.nombre, telefono: e.telefono });
    else {
      const cambios: Partial<Lead> = {};
      if (lead.canal !== "telegram") cambios.canal = "telegram";
      if (e.telefono && !lead.telefono) cambios.telefono = e.telefono;
      if (Object.keys(cambios).length) lead = await repo.actualizarLead(lead.id, cambios);
    }
    const a = e.archivo
      ? await this.recogerArchivo(agenciaId, lead.id, e.archivo, async () => {
          const tg = await this.agencias.credencialesTelegram(agenciaId);
          if (!tg) throw new Error("Telegram no está conectado");
          return { ...(await canales.descargarArchivoTelegram(tg.token, e.archivo!.id)), mime: e.archivo!.mime };
        })
      : null;
    await repo.anadirMensaje(lead.id, { de: "lead", canal: "telegram", texto: e.texto, adjuntos: a?.adjunto ? [a.adjunto] : undefined });
    if (/^\s*(baja|stop|\/stop)\s*$/i.test(e.texto)) {
      return repo.actualizarLead(lead.id, { estado: "descartado", notas: "Pidió no recibir más mensajes" });
    }
    await this.trasMensajeDelContacto(agenciaId, lead, e.texto + (a?.nota ?? ""), a?.paraModelo);
    return lead;
  }

  /**
   * Mensaje por Messenger (página de Facebook) o por Instagram. Entra en el mismo panel que
   * WhatsApp y el asistente contesta igual, por el mismo canal y dentro de las 24 h que deja Meta.
   */
  async recibirSocial(agenciaId: string, e: { canal: canales.CanalSocial; remitenteId: string; nombre?: string; texto: string; archivo?: canales.MensajeEntranteSocial["archivo"] }) {
    const repo = this.repo(agenciaId);
    const campo = e.canal === "instagram" ? "instagramId" : "messengerId";
    let lead = await repo.buscarLead({ [campo]: e.remitenteId }, { incluirDescartados: true });
    if (!lead) {
      // El nombre se pide a Meta solo la primera vez (en la demo llega ya en el mensaje)
      const nombre = e.nombre ?? (await canales.perfilSocial(await this.agencias.credencialesPaginaMeta(agenciaId), e.canal, e.remitenteId));
      lead = await repo.crearLead({ canal: e.canal, origen: e.canal, [campo]: e.remitenteId, nombre });
    } else if (lead.canal !== e.canal) lead = await repo.actualizarLead(lead.id, { canal: e.canal });
    const a = e.archivo
      ? await this.recogerArchivo(agenciaId, lead.id, e.archivo, async () => {
          const r = await canales.descargarAdjuntoSocial(e.archivo!.url);
          return { datos: r.datos, mime: r.mime === "application/octet-stream" ? e.archivo!.mime : r.mime };
        })
      : null;
    await repo.anadirMensaje(lead.id, { de: "lead", canal: e.canal, texto: e.texto, adjuntos: a?.adjunto ? [a.adjunto] : undefined });
    if (/^\s*(baja|stop)\s*$/i.test(e.texto)) {
      return repo.actualizarLead(lead.id, { estado: "descartado", notas: "Pidió no recibir más mensajes" });
    }
    await this.trasMensajeDelContacto(agenciaId, lead, e.texto + (a?.nota ?? ""), a?.paraModelo);
    return lead;
  }

  /** Un email ya normalizado (webhook o buzón): aviso de portal, respuesta de un cliente o nada. */
  async entradaEmail(agenciaId: string, e: EmailEntrante, soloConocidos = false): Promise<"portal" | "cliente" | "ignorado"> {
    // Los avisos de portales se leen del cuerpo entero (también si llegan reenviados)
    if (esEmailDePortal(e.asunto, e.completo)) {
      await this.recibirLeadPortal(agenciaId, leerEmailPortal(e.asunto, e.completo, e.de), { asunto: e.asunto, texto: e.completo });
      return "portal";
    }
    // Viene de un portal pero no con el formato conocido: lo lee la IA (aunque llegue de un no-reply)
    const portal = portalDelEmail(e);
    if (portal) return this.avisoDePortalConIA(agenciaId, e, portal);
    // Rebotes y respuestas automáticas no se contestan: evita bucles entre contestadores
    if (e.automatico || !e.texto) return "ignorado";
    // En el buzón de la agencia hay de todo (proveedores, bancos, compañeros): solo se contesta
    // a quien ya es contacto; el resto lo sigue viendo la agencia en su correo, como siempre
    if (soloConocidos && !(await this.repo(agenciaId).buscarLead({ email: e.de }))) return "ignorado";
    await this.recibirEmail(agenciaId, { de: e.de, nombre: e.nombre, asunto: e.asunto, texto: e.texto });
    return "cliente";
  }

  private revisandoBuzon = new Set<string>();
  private ultimaRevisionBuzon = new Map<string, number>();

  /** Lee los correos nuevos del buzón de la agencia (como mucho cada 2 minutos). */
  async revisarBuzon(agenciaId: string, forzar = false) {
    const ahora = this.opciones.ahora().getTime();
    if (!forzar && ahora - (this.ultimaRevisionBuzon.get(agenciaId) ?? 0) < 120_000) return null;
    if (this.revisandoBuzon.has(agenciaId)) return null;
    const b = await this.agencias.buzon(agenciaId);
    if (!b) return null;
    this.revisandoBuzon.add(agenciaId);
    this.ultimaRevisionBuzon.set(agenciaId, ahora);
    const cuenta = { portal: 0, cliente: 0, ignorado: 0 };
    try {
      const imap = this.opciones.imap ?? imapReal;
      const r = await imap.leer(b.cred, b.posicion, MAXIMO_POR_VUELTA);
      // Se guarda la posición antes de procesar: un fallo nunca hace contestar dos veces
      await this.agencias.anotarBuzon(agenciaId, { posicion: r.posicion, revisado: this.opciones.ahora(), error: null });
      await this.arreglado(agenciaId, "buzon");
      const propias = new Set([b.cred.usuario.toLowerCase(), leerDireccionDe(entorno.email.from)].filter(Boolean));
      for (const e of r.correos) {
        if (propias.has(e.de)) {
          cuenta.ignorado++;
          continue;
        }
        try {
          cuenta[await this.entradaEmail(agenciaId, e, true)]++;
        } catch (x) {
          console.error("[buzón]", (x as Error).message);
        }
      }
      return cuenta;
    } catch (x) {
      await this.agencias.anotarBuzon(agenciaId, { revisado: this.opciones.ahora(), error: (x as Error).message });
      await this.fallo(agenciaId, "buzon", "El buzón de la agencia no se puede leer", (x as Error).message);
      throw x;
    } finally {
      this.revisandoBuzon.delete(agenciaId);
    }
  }

  async recibirEmail(agenciaId: string, e: { de: string; nombre?: string; asunto: string; texto: string }) {
    const repo = this.repo(agenciaId);
    let lead = await repo.buscarLead({ email: e.de }, { incluirDescartados: true });
    if (!lead) lead = await repo.crearLead({ canal: "email", origen: "email", email: e.de, nombre: e.nombre, asuntoEmail: e.asunto });
    else lead = await repo.actualizarLead(lead.id, { canal: "email", asuntoEmail: lead.asuntoEmail ?? e.asunto });
    await repo.anadirMensaje(lead.id, { de: "lead", canal: "email", texto: e.texto, asunto: e.asunto });
    await this.trasMensajeDelContacto(agenciaId, lead, `Asunto: ${e.asunto}\n${e.texto}`);
    return lead;
  }

  /**
   * Email de un portal que el lector fijo no entiende: la IA decide si es una persona interesada
   * (entra como lead de portal), publicidad u otra cosa (no se contesta). Si no se puede leer o
   * no trae cómo contactar, queda en el CRM para que lo mire una persona: nunca se pierde un lead.
   */
  private async avisoDePortalConIA(agenciaId: string, e: EmailEntrante, portal: string): Promise<"portal" | "ignorado"> {
    let lectura: LecturaPortal;
    try {
      const repo = this.repo(agenciaId);
      lectura = await leerAvisoConIA(conConsumo(this.llamar, repo), e, portal);
    } catch (x) {
      await this.fallo(agenciaId, "portal-ia", "No se ha podido leer un aviso de portal", `${portal} · «${e.asunto}»: ${(x as Error).message}`);
      await this.avisoDePortalSinLeer(agenciaId, e, portal, "El asistente no ha podido leerlo");
      return "portal";
    }
    if (lectura.tipo !== "cliente" || !lectura.lead) {
      console.info(`[portal] ${agenciaId} ${portal} «${e.asunto}» → ${lectura.tipo}: ${lectura.motivo}`);
      return "ignorado";
    }
    if (!lectura.lead.email && !lectura.lead.telefono) {
      await this.avisoDePortalSinLeer(agenciaId, e, portal, "No trae ni email ni teléfono del interesado");
      return "portal";
    }
    await this.recibirLeadPortal(agenciaId, lectura.lead, { asunto: e.asunto, texto: e.completo });
    return "portal";
  }

  /** Deja el aviso en el CRM, pasado a una persona, con un aviso urgente para el equipo. */
  private async avisoDePortalSinLeer(agenciaId: string, e: EmailEntrante, portal: string, motivo: string) {
    const repo = this.repo(agenciaId);
    const lead = await repo.crearLead({ canal: "email", origen: portal, asuntoEmail: e.asunto });
    await repo.anadirMensaje(lead.id, { de: "lead", canal: "email", texto: e.completo, asunto: e.asunto });
    await repo.actualizarLead(lead.id, { estado: "humano", notas: `Aviso de ${portal} para revisar a mano: ${motivo}.` });
    await repo.crearAviso({ comercialId: null, leadId: lead.id, tipo: "humano", urgencia: "alta", texto: `Ha llegado un aviso de ${portal} que hay que revisar a mano (${motivo.toLowerCase()}): «${e.asunto}»` });
  }

  /** Lead que llega por el email de aviso de un portal: se responde ya, sin esperar. */
  async recibirLeadPortal(agenciaId: string, d: LeadPortal, emailOriginal: { asunto: string; texto: string }) {
    const ctx = await this.contexto(agenciaId);
    const repo = ctx.repo;
    const inmueble = ctx.inmuebles.find((i) => i.ref === d.ref);
    let lead = await repo.buscarLead({ telefono: d.telefono, email: d.email });
    if (!lead) {
      lead = await repo.crearLead({
        canal: "email",
        origen: d.portal,
        nombre: d.nombre,
        email: d.email,
        telefono: d.telefono,
        inmuebleRef: inmueble?.ref,
        comercialId: inmueble && ctx.comerciales.some((c) => c.id === inmueble.comercial && c.activo) ? inmueble.comercial : null,
        asuntoEmail: `Tu consulta sobre ${inmueble?.titulo ?? "nuestro inmueble"}${inmueble ? " (" + inmueble.ref + ")" : ""}`,
      });
    }
    await repo.anadirMensaje(lead.id, { de: "lead", canal: "email", texto: emailOriginal.texto, asunto: emailOriginal.asunto });
    const id = lead.id;
    // Plan sin respuesta automática: se deja la respuesta sugerida para que el equipo la envíe
    if (!tiene(ctx.agencia, "ia_autonoma")) {
      await this.encolar(id, () => this.dejarBorrador(ctx, id, `Nuevo contacto de ${d.portal}${d.ref ? ` por ${d.ref}` : ""}: ${d.mensaje || "(sin mensaje)"}`));
      return (await repo.lead(id))!;
    }
    const agente = new Agente(ctx, this.llamar);
    const contexto = `${agente.cabecera("email")}
[Evento interno: nuevo contacto desde el portal ${d.portal} por el inmueble ${d.ref ?? "(sin referencia)"}. Respóndele por email. Datos que dejó: nombre ${d.nombre ?? "-"}, email ${d.email ?? "-"}, teléfono ${d.telefono ?? "-"}. Si tiene teléfono, el sistema le enviará además un WhatsApp para que pueda seguir por ahí si lo prefiere.]
Mensaje del contacto: ${d.mensaje || "(sin mensaje)"}`;
    await this.encolar(id, async () => {
      await this.turnoYEnviar(ctx, id, contexto, "email");
      const actual = (await repo.lead(id))!;
      if (actual.telefono && ctx.agencia.config.whatsapp.primerContactoTrasLeadDePortal && actual.estado !== "humano") {
        await this.enviarPlantilla(ctx, actual, ctx.agencia.config.whatsapp.plantillaPrimerContacto);
      }
      this.programarUnion(agenciaId, id);
    });
    return (await repo.lead(id))!;
  }

  private async trasMensajeDelContacto(agenciaId: string, lead: Lead, texto: string, archivo?: ArchivoParaModelo) {
    const repo = this.repo(agenciaId);
    if (lead.pausaHasta && Date.parse(lead.pausaHasta) > this.opciones.ahora().getTime()) {
      await repo.crearAviso({ comercialId: lead.comercialId, leadId: lead.id, tipo: "humano", urgencia: "normal", texto: `${lead.nombre ?? "Un contacto"} te ha contestado (hoy lo llevas tú desde el móvil): ${texto.slice(0, 200)}` });
      return;
    }
    if (lead.estado === "humano") {
      await repo.crearAviso({ comercialId: lead.comercialId, leadId: lead.id, tipo: "humano", urgencia: "alta", texto: `Nuevo mensaje de ${lead.nombre ?? "un contacto"} (lo llevas tú): ${texto.slice(0, 200)}` });
      return;
    }
    if (lead.estado === "descartado") {
      // Vuelve a escribir quien se dio de baja o se descartó: es él quien retoma el contacto,
      // así que el asistente le contesta y el equipo se entera.
      const deBaja = /no recibir más mensajes/i.test(lead.notas ?? "");
      lead = await repo.actualizarLead(lead.id, { estado: "conversando", notas: deBaja ? null : lead.notas });
      await repo.crearAviso({
        comercialId: lead.comercialId,
        leadId: lead.id,
        tipo: "humano",
        urgencia: "normal",
        texto: `Vuelve a escribir ${lead.nombre ?? "un contacto"}, que estaba ${deBaja ? "dado de baja" : "descartado"}. El asistente le contesta: ${texto.slice(0, 200)}`,
      });
      await repo.anadirHistorial(
        lead.id,
        { role: "user", content: [{ type: "text", text: `[Evento interno: este contacto ${deBaja ? "pidió no recibir más mensajes" : "estaba descartado"} y ahora vuelve a escribir por su cuenta. Atiéndele con normalidad.]` }] },
        { role: "assistant", content: [{ type: "text", text: "(Anotado.)" }] },
      );
    }
    // El contacto ha vuelto a escribir: los seguimientos empiezan de cero
    if (lead.seguimientosEnviados) await repo.actualizarLead(lead.id, { seguimientosEnviados: 0 });
    const p = this.pendientes.get(lead.id) ?? { agenciaId, textos: [], archivos: [] };
    p.textos.push(texto);
    if (archivo) p.archivos.push(archivo);
    this.pendientes.set(lead.id, p);
    clearTimeout(this.temporizadores.get(lead.id));
    // Agrupa varios mensajes seguidos antes de responder, como haría una persona
    this.temporizadores.set(
      lead.id,
      setTimeout(() => {
        this.temporizadores.delete(lead.id);
        this.procesar(lead.id).catch((err) => console.error("[motor]", err));
      }, this.opciones.agruparMs),
    );
  }

  private procesar(leadId: string) {
    return this.encolar(leadId, async () => {
      const p = this.pendientes.get(leadId);
      this.pendientes.delete(leadId);
      if (!p?.textos.length) return;
      const ctx = await this.contexto(p.agenciaId);
      const lead = await ctx.repo.lead(leadId);
      if (!lead || lead.estado === "humano" || lead.estado === "descartado") return;
      if (lead.pausaHasta && Date.parse(lead.pausaHasta) > this.opciones.ahora().getTime()) return;
      if (!tiene(ctx.agencia, "ia_autonoma")) return this.dejarBorrador(ctx, leadId, p.textos.join(" "));
      const agente = new Agente(ctx, this.llamar);
      await this.turnoYEnviar(ctx, leadId, `${agente.cabecera(lead.canal)}\n${p.textos.join("\n")}`, lead.canal, p.archivos);
      // Si en esta conversación ha dado un teléfono o email que ya tenía otra ficha, se unen
      this.programarUnion(p.agenciaId, leadId);
    });
  }

  // ---------- Ficha única: el mismo cliente por varios canales ----------

  /**
   * Une esta ficha con las que tengan su mismo teléfono o email, cuando termine lo que esté
   * haciendo el asistente con ella. Se lanza al acabar cada turno y al editar la ficha.
   */
  private programarUnion(agenciaId: string, leadId: string) {
    const p = this.unirSiCoincide(agenciaId, leadId).catch((e) => console.error("[unir fichas]", (e as Error).message));
    this.enCurso.add(p);
    p.finally(() => this.enCurso.delete(p));
  }

  /** Une la ficha con las que tienen su mismo teléfono o email. Devuelve la ficha con la que se queda. */
  async unirSiCoincide(agenciaId: string, leadId: string): Promise<string> {
    const repo = this.repo(agenciaId);
    let actual = leadId;
    for (const c of await repo.coincidenciasFuertes(leadId)) {
      const r = await this.unir(agenciaId, actual, c.id, c.motivo, null).catch((e) => {
        console.error("[unir fichas]", (e as Error).message);
        return null;
      });
      if (r) actual = r.principalId;
    }
    return actual;
  }

  /**
   * Une dos fichas del mismo cliente. Se queda la más antigua (el cliente de siempre) y absorbe la
   * otra. Espera a que los dos contactos estén libres, siempre en el mismo orden para no bloquearse.
   */
  async unir(agenciaId: string, x: string, y: string, motivo: "telefono" | "email" | "manual", quien: string | null): Promise<{ principalId: string; absorbidoId: string } | null> {
    if (x === y) return null;
    const [primero, segundo] = x < y ? [x, y] : [y, x];
    return this.encolar(primero, () =>
      this.encolar(segundo, async () => {
        const repo = this.repo(agenciaId);
        const [a, b] = await Promise.all([repo.lead(x), repo.lead(y)]);
        if (!a || !b) return null;
        const [principal, absorbido] = Date.parse(a.creadoEn) <= Date.parse(b.creadoEn) ? [a, b] : [b, a];
        const r = await repo.unirLeads(principal.id, absorbido.id, motivo, quien);
        if (!r) return null;
        // Mensajes de la absorbida que esperaban respuesta: ahora los contesta la principal
        const pend = this.pendientes.get(absorbido.id);
        if (pend) {
          this.pendientes.delete(absorbido.id);
          clearTimeout(this.temporizadores.get(absorbido.id));
          this.temporizadores.delete(absorbido.id);
          const destino = this.pendientes.get(principal.id) ?? { agenciaId, textos: [], archivos: [] };
          destino.textos.push(...pend.textos);
          destino.archivos.push(...pend.archivos);
          this.pendientes.set(principal.id, destino);
          clearTimeout(this.temporizadores.get(principal.id));
          this.temporizadores.set(
            principal.id,
            setTimeout(() => {
              this.temporizadores.delete(principal.id);
              this.procesar(principal.id).catch((err) => console.error("[motor]", err));
            }, this.opciones.agruparMs),
          );
        }
        const ag = await this.agencias.porId(agenciaId);
        if (ag) canales.notificarCrm(urlWebhook(ag), "contactos_unidos", { leadId: principal.id, unidoId: absorbido.id, motivo });
        return { principalId: principal.id, absorbidoId: absorbido.id };
      }),
    );
  }

  /**
   * Une todas las fichas que ya comparten teléfono o email (las de antes de esta función, o las que
   * se editaron fuera del panel). Va en la vuelta de cada minuto: lo normal es que no haya ninguna.
   */
  async unirCoincidentes(agenciaId: string): Promise<number> {
    let n = 0;
    for (const [x, y, motivo] of await this.repo(agenciaId).parejasFuertes()) {
      const r = await this.unir(agenciaId, x, y, motivo, null).catch((e) => {
        console.error("[unir fichas]", (e as Error).message);
        return null;
      });
      if (r) n++;
    }
    return n;
  }

  /** Deshace una unión hecha por error. */
  async separar(agenciaId: string, unionId: string, quien: string | null) {
    const repo = this.repo(agenciaId);
    const u = await repo.union(unionId);
    if (!u) return null;
    const [primero, segundo] = u.principalId < u.absorbidoId ? [u.principalId, u.absorbidoId] : [u.absorbidoId, u.principalId];
    return this.encolar(primero, () => this.encolar(segundo, () => repo.separarUnion(unionId, quien)));
  }

  /**
   * Plan sin respuesta automática (Esencial): el asistente redacta la respuesta pero no la envía.
   * La deja en la ficha como respuesta sugerida y avisa al equipo, que la revisa y la envía.
   */
  private async dejarBorrador(ctx: Ctx, leadId: string, recibido: string) {
    const lead = await ctx.repo.lead(leadId);
    if (!lead) return;
    const quien = ctx.comerciales.find((c) => c.id === lead.comercialId)?.nombre ?? `el equipo de ${ctx.agencia.nombre}`;
    const primera = !lead.mensajes.some((m) => m.de === "agente" || m.de === "comercial");
    const nombre = lead.nombre ?? "Un contacto";
    try {
      const texto = await new Agente(ctx, this.llamar).sugerir(lead, quien, primera ? { privacidad: urlPrivacidad(ctx.agencia) } : {});
      await ctx.repo.actualizarLead(leadId, { borrador: texto, borradorEn: this.opciones.ahora().toISOString() });
      const aviso = await ctx.repo.crearAviso({ leadId, comercialId: lead.comercialId, tipo: "humano", urgencia: "normal", texto: `${nombre} ha escrito: ${recibido.slice(0, 200)}. Tienes una respuesta sugerida para revisar y enviar.` });
      ctx.alNotificar?.("humano", { aviso, lead: await ctx.repo.lead(leadId) });
      await this.arreglado(ctx.agencia.id, "asistente");
    } catch (err) {
      console.error(`[borrador ${ctx.agencia.slug}]`, (err as Error).message);
      await ctx.repo.crearAviso({ leadId, comercialId: lead.comercialId, tipo: "humano", urgencia: "alta", texto: `${nombre} ha escrito: ${recibido.slice(0, 200)}. No se ha podido preparar una respuesta sugerida: contéstale tú.` });
    }
  }

  private async turnoYEnviar(ctx: Ctx, leadId: string, texto: string, canal: Canal, archivos: ArchivoParaModelo[] = []) {
    const repo = ctx.repo;
    const comercialId = async () => (await repo.lead(leadId))?.comercialId;
    try {
      const r = await new Agente(ctx, this.llamar).turno(leadId, texto, archivos);
      if (r.rechazado) {
        await this.enviar(ctx, leadId, "Gracias por tu mensaje. Un compañero de la agencia te responde en breve.", canal);
        await repo.actualizarLead(leadId, { estado: "humano" });
        await repo.crearAviso({ leadId, comercialId: await comercialId(), tipo: "humano", urgencia: "alta", texto: "El asistente no ha podido responder a este contacto. Revisa la conversación." });
        return;
      }
      if (r.texto) await this.enviar(ctx, leadId, r.texto, canal);
      await this.arreglado(ctx.agencia.id, "asistente");
    } catch (err) {
      console.error(`[agente ${ctx.agencia.slug}] error:`, err);
      const m = (err as Error).message;
      if (/^Meta \(Messenger\/Instagram\).*(token|OAuth|sesión|session)/i.test(m)) {
        await this.fallo(ctx.agencia.id, "meta-social", "Meta rechaza el token de la página de Facebook", `${m}\n\nHay que volver a conectar Facebook e Instagram en Canales.`);
      } else if (/WhatsApp API (401|403)|OAuthException|access token/i.test(m)) {
        await this.fallo(ctx.agencia.id, "whatsapp", "WhatsApp rechaza el token de la agencia", `${m}\n\nHay que generar un token nuevo en Meta y volver a conectarlo en Canales.`);
      } else {
        await this.fallo(ctx.agencia.id, "asistente", "El asistente falla al responder", m);
      }
      await repo.anadirMensaje(leadId, { de: "sistema", canal, texto: `Error del asistente: ${(err as Error).message}` });
      await repo.crearAviso({ leadId, comercialId: await comercialId(), tipo: "humano", urgencia: "alta", texto: "El asistente ha fallado al responder a este contacto. Contéstale tú." });
    }
  }

  // ---------- Salidas ----------

  private async enviar(ctx: Ctx, leadId: string, texto: string, canal: Canal, de: "agente" | "comercial" = "agente") {
    const lead = (await ctx.repo.lead(leadId))!;
    if (canal === "whatsapp") {
      if (!lead.telefono) throw new Error("El contacto no tiene teléfono");
      const r = await canales.whatsappTexto(ctx.cred, lead.telefono, texto);
      if (ctx.cred) await this.arreglado(ctx.agencia.id, "whatsapp");
      await ctx.repo.anadirMensaje(leadId, { de, canal, texto, idExterno: canales.idEnviado(r) });
    } else if (canal === "telegram") {
      if (!lead.telegramChatId) throw new Error("El contacto no tiene chat de Telegram");
      await canales.telegramTexto(ctx.tg, lead.telegramChatId, texto);
      await ctx.repo.anadirMensaje(leadId, { de, canal, texto });
    } else if (esSocial(canal)) {
      const destino = idSocial(lead, canal);
      if (!destino) throw new Error(`El contacto no tiene chat de ${NOMBRE_SOCIAL[canal]}`);
      // Messenger e Instagram no tienen negrita: se quitan los asteriscos del estilo WhatsApp
      const plano = texto.replace(/\*([^*\n]+)\*/g, "$1");
      const r = await canales.socialTexto(ctx.meta, canal, destino, plano);
      if (ctx.meta) await this.arreglado(ctx.agencia.id, "meta-social");
      await ctx.repo.anadirMensaje(leadId, { de, canal, texto: plano, idExterno: canales.idEnviadoSocial(r) });
    } else {
      if (!lead.email) throw new Error("El contacto no tiene email");
      // Por si el modelo añade una línea «Asunto: ...» al principio del cuerpo
      texto = texto.replace(/^\s*asunto:[^\n]*\n+/i, "");
      const asunto = lead.asuntoEmail?.startsWith("Re:") ? lead.asuntoEmail : `Re: ${lead.asuntoEmail ?? "Tu consulta"}`;
      await this.correo({
        para: lead.email,
        asunto,
        texto,
        nombreRemitente: ctx.agencia.nombre,
        // Las respuestas del cliente vuelven al buzón que lee la app
        responderA: ctx.agencia.buzon?.usuario || (entorno.email.dominioEntrante ? `${ctx.agencia.emailToken}@${entorno.email.dominioEntrante}` : undefined),
      });
      await ctx.repo.anadirMensaje(leadId, { de, canal, texto, asunto });
    }
    canales.notificarCrm(urlWebhook(ctx.agencia), "mensaje_enviado", { leadId, canal, texto, de });
  }

  private async enviarPlantilla(ctx: Ctx, lead: Lead, nombre: string, extra: string[] = [], ref = lead.inmuebleRef, de: "agente" | "comercial" = "agente") {
    const inmueble = ctx.inmuebles.find((i) => i.ref === ref);
    const piso = inmueble ? inmueble.titulo.replace(/^Alquiler: /, "el ") : ref === REF_VALORACION ? "la valoración de tu vivienda" : "el inmueble";
    const parametros = [lead.nombre?.split(" ")[0] ?? "", piso, ...extra];
    const plantilla = ctx.agencia.config.whatsapp.plantillas[nombre] ?? "";
    const r = await canales.whatsappPlantilla(ctx.cred, lead.telefono!, nombre, parametros);
    await ctx.repo.anadirMensaje(lead.id, { de, canal: "whatsapp", texto: canales.rellenarPlantilla(plantilla, parametros), plantilla: nombre, idExterno: canales.idEnviado(r) });
  }

  /**
   * WhatsApp, Messenger e Instagram solo dejan escribir libremente en las 24 h siguientes al último
   * mensaje del contacto por ese mismo canal. Se mira el canal por el que se le contesta (el del contacto).
   */
  fueraDeVentana(lead: Lead, canal: Canal = lead.canal) {
    if (!CANALES_VENTANA_24H.includes(canal)) return false;
    const ultimo = [...lead.mensajes].reverse().find((m) => m.de === "lead" && m.canal === canal);
    return !ultimo || this.opciones.ahora().getTime() - Date.parse(ultimo.en) > VENTANA_24H_MS;
  }

  // ---------- Persona al mando ----------

  /** Canales por los que se le puede escribir según los datos de su ficha. */
  canalesDe(lead: Lead): Canal[] {
    return [
      lead.telefono && "whatsapp",
      lead.email && "email",
      lead.telegramChatId && "telegram",
      lead.messengerId && "messenger",
      lead.instagramId && "instagram",
    ].filter(Boolean) as Canal[];
  }

  /**
   * Una persona de la agencia contesta. Por defecto, por el último canal por el que escribió el
   * cliente; si la ficha une varios canales, puede elegir otro (p. ej. el email de quien escribió por Instagram).
   */
  async responderComoComercial(agenciaId: string, leadId: string, texto: string, quien: string, canalElegido?: Canal) {
    const ctx = await this.contexto(agenciaId);
    const lead = await ctx.repo.lead(leadId);
    if (!lead) throw new Error("No existe el contacto");
    const canal = canalElegido ?? lead.canal;
    if (canalElegido && !this.canalesDe(lead).includes(canal)) {
      throw new Error(`Este contacto no tiene ${({ whatsapp: "teléfono", email: "email", telegram: "chat de Telegram", messenger: "chat de Messenger", instagram: "chat de Instagram" } as const)[canal]}: elige otro canal.`);
    }
    if (canal === "whatsapp" && this.fueraDeVentana(lead, canal)) {
      throw new Error("Han pasado más de 24 h desde su último WhatsApp: Meta solo permite plantillas aprobadas.");
    }
    if (esSocial(canal) && this.fueraDeVentana(lead, canal)) {
      throw new Error(`Han pasado más de 24 h desde su último mensaje por ${NOMBRE_SOCIAL[canal]}: Meta ya no deja contestarle por ahí. Llámale o escríbele por otra vía.`);
    }
    await this.encolar(leadId, async () => {
      await this.enviar(ctx, leadId, texto, canal, "comercial");
      if (lead.borrador) await ctx.repo.actualizarLead(leadId, { borrador: null, borradorEn: null });
      await ctx.repo.anadirHistorial(
        leadId,
        { role: "user", content: [{ type: "text", text: `[Evento interno: ${quien}, de la agencia, ha escrito al contacto: «${texto}»]` }] },
        { role: "assistant", content: [{ type: "text", text: "(Anotado. Sigo en pausa mientras lo lleva la agencia.)" }] },
      );
    });
  }

  // ---------- Chat de prueba ----------

  /** Mensajes del chat de prueba de esta persona (vacío si aún no lo ha usado). */
  async chatDePrueba(agenciaId: string, usuarioId: string) {
    const lead = await this.repo(agenciaId).leadDePrueba(usuarioId);
    return lead?.mensajes.filter((m) => m.de === "lead" || m.de === "agente") ?? [];
  }

  /**
   * Habla con el asistente como si fuera un cliente. Usa la cartera, el horario y las reglas
   * reales, pero no envía nada por ningún canal, no agenda ni avisa a nadie, y el contacto
   * de prueba no aparece en Conversaciones ni en las métricas.
   */
  async probar(agenciaId: string, usuarioId: string, texto: string): Promise<string | null> {
    const ctx = await this.contexto(agenciaId);
    let lead = await ctx.repo.leadDePrueba(usuarioId);
    if (!lead) lead = await ctx.repo.crearLead({ canal: "whatsapp", origen: `prueba:${usuarioId}`, prueba: true });
    const id = lead.id;
    return this.encolar(id, async () => {
      // Sin envíos reales: ni fotos por WhatsApp ni avisos al CRM
      const ctxPrueba: Ctx = { ...ctx, enviarFotos: undefined, alNotificar: () => {} };
      await ctx.repo.anadirMensaje(id, { de: "lead", canal: "whatsapp", texto });
      const agente = new Agente(ctxPrueba, this.llamar);
      const r = await agente.turno(id, `${agente.cabecera("whatsapp")}\n${texto}`);
      const respuesta = r.rechazado ? "(El asistente no ha querido responder a esto; con un cliente real pasaría la conversación a una persona.)" : r.texto;
      if (respuesta) await ctx.repo.anadirMensaje(id, { de: "agente", canal: "whatsapp", texto: respuesta });
      return respuesta;
    });
  }

  /** Empieza el chat de prueba desde cero. */
  async reiniciarPrueba(agenciaId: string, usuarioId: string) {
    const repo = this.repo(agenciaId);
    const lead = await repo.leadDePrueba(usuarioId);
    if (lead) await repo.borrarLead(lead.id);
  }

  /** Borrador de respuesta para que el comercial lo revise antes de enviarlo. No envía nada. */
  async sugerirRespuesta(agenciaId: string, leadId: string, quien: string) {
    const ctx = await this.contexto(agenciaId);
    const lead = await ctx.repo.lead(leadId);
    if (!lead) throw new Error("No existe el contacto");
    return new Agente(ctx, this.llamar).sugerir(lead, quien);
  }

  /**
   * El equipo escribe por WhatsApp con una plantilla aprobada (lo único que Meta deja pasadas 24 h
   * desde el último mensaje del cliente, o para escribir primero a quien no ha escrito nunca).
   */
  async enviarPlantillaComercial(agenciaId: string, leadId: string, nombre: string, quien: string) {
    const ctx = await this.contexto(agenciaId);
    const lead = await ctx.repo.lead(leadId);
    if (!lead) throw new Error("No existe el contacto");
    if (!lead.telefono) throw new Error("El contacto no tiene teléfono");
    if (lead.estado === "descartado" && /no recibir más mensajes/i.test(lead.notas ?? "")) throw new Error("Este contacto pidió no recibir más mensajes");
    if (!plantillasParaEquipo(ctx.agencia.config).some((p) => p.nombre === nombre)) throw new Error(`La plantilla «${nombre}» no está entre las aprobadas que se pueden enviar a mano`);
    await this.encolar(leadId, async () => {
      await this.enviarPlantilla(ctx, lead, nombre, [], lead.inmuebleRef, "comercial");
      if (lead.canal !== "whatsapp") await ctx.repo.actualizarLead(leadId, { canal: "whatsapp" });
      if (lead.borrador) await ctx.repo.actualizarLead(leadId, { borrador: null, borradorEn: null });
      await ctx.repo.anadirHistorial(
        leadId,
        { role: "user", content: [{ type: "text", text: `[Evento interno: ${quien}, de la agencia, ha escrito al contacto por WhatsApp con la plantilla «${nombre}».]` }] },
        { role: "assistant", content: [{ type: "text", text: "(Anotado.)" }] },
      );
    });
  }

  async devolverAlAgente(agenciaId: string, leadId: string) {
    const repo = this.repo(agenciaId);
    await repo.actualizarLead(leadId, { estado: "conversando", pausaHasta: null });
    await repo.anadirHistorial(
      leadId,
      { role: "user", content: [{ type: "text", text: "[Evento interno: la agencia te devuelve la conversación. Vuelves a atender tú al contacto: contesta a lo que te escriba, aunque responda a algo que le preguntó una persona de la agencia.]" }] },
      { role: "assistant", content: [{ type: "text", text: "(Anotado.)" }] },
    );
    // Lo que el contacto escribió mientras lo llevaba una persona y nadie le contestó:
    // el asistente le responde ahora, en vez de dejarlo esperando.
    const lead = await repo.lead(leadId);
    const sinContestar: string[] = [];
    for (const m of [...(lead?.mensajes ?? [])].reverse()) {
      if (m.de === "sistema") continue;
      if (m.de !== "lead") break;
      sinContestar.unshift(m.texto);
    }
    if (!sinContestar.length) return;
    const p = this.pendientes.get(leadId) ?? { agenciaId, textos: [], archivos: [] };
    p.textos.unshift(...sinContestar.filter((t) => !p.textos.includes(t)));
    this.pendientes.set(leadId, p);
    this.procesar(leadId).catch((err) => console.error("[motor]", err));
  }

  /**
   * «Por revisar» → es cliente: entra en el CRM con los mensajes que dejó. El asistente no contesta
   * a esos mensajes viejos (el equipo decide); sí a lo que escriba a partir de ahora.
   */
  async porRevisarACliente(agenciaId: string, telefono: string): Promise<Lead | null> {
    const repo = this.repo(agenciaId);
    const p = await repo.quitarPorRevisar(telefono);
    if (!p) return null;
    await repo.clasificarContactosWhatsApp([{ telefono: p.telefono, nombre: p.nombre }], "cliente");
    let lead = await repo.buscarLead({ telefono: p.telefono }, { incluirDescartados: true });
    if (!lead) lead = await repo.crearLead({ canal: "whatsapp", origen: "whatsapp", telefono: p.telefono, nombre: p.nombre });
    for (const m of p.mensajes) await repo.anadirMensaje(lead.id, { de: "lead", canal: "whatsapp", texto: m.texto });
    await repo.crearAviso({ comercialId: lead.comercialId, leadId: lead.id, tipo: "humano", urgencia: "normal", texto: `${p.nombre ?? "Un contacto"} estaba en «Por revisar» y ahora es cliente. Contéstale tú; lo siguiente que escriba lo atiende el asistente.` });
    return (await repo.lead(lead.id))!;
  }

  async pasarAPersona(agenciaId: string, leadId: string) {
    await this.repo(agenciaId).actualizarLead(leadId, { estado: "humano" });
  }

  // ---------- Seguimientos ----------

  iniciarSeguimientos(cadaMs = 60_000) {
    this.intervalo = setInterval(
      () => this.seguimientosTodas().catch((e) => console.error("[seguimientos]", e)),
      Math.max(1000, cadaMs * entorno.escalaSeguimientos),
    );
  }

  detener() {
    if (this.intervalo) clearInterval(this.intervalo);
    for (const t of this.temporizadores.values()) clearTimeout(t);
  }

  private ultimaPurga = 0;

  /** Borra los contactos que han superado el plazo de conservación de cada agencia (como mucho una vez por hora). */
  async purgarAntiguos(forzar = false) {
    const ahora = this.opciones.ahora();
    if (!forzar && ahora.getTime() - this.ultimaPurga < 3_600_000) return 0;
    this.ultimaPurga = ahora.getTime();
    let total = 0;
    for (const a of await this.agencias.listar()) {
      const meses = a.config.conservacionMeses ?? CONSERVACION_MESES_POR_DEFECTO;
      const limite = new Date(ahora);
      limite.setMonth(limite.getMonth() - meses);
      const n = await this.repo(a.id).purgarAntiguos(limite, ahora);
      if (n) console.log(`[conservación ${a.slug}] ${n} contacto(s) borrados por superar ${meses} meses sin actividad`);
      total += n;
    }
    return total;
  }

  async seguimientosTodas() {
    await this.purgarAntiguos().catch((e) => console.error("[conservación]", e));
    const semana = new Date(this.opciones.ahora().getTime() - 7 * 86_400_000);
    await this.db.query("delete from entrantes_vistos where en < $1", [semana]).catch((e) => console.error("[entrantes]", (e as Error).message));
    await this.db.query("delete from whatsapp_por_revisar where en < $1", [semana]).catch((e) => console.error("[por revisar]", (e as Error).message));
    for (const a of await this.agencias.listar()) {
      if (!a.activa) continue;
      await this.revisarBuzon(a.id).catch((e) => console.error(`[buzón ${a.slug}]`, (e as Error).message));
      await this.refrescarCalendarios(a).catch((e) => console.error(`[calendarios ${a.slug}]`, (e as Error).message));
      await this.unirCoincidentes(a.id).catch((e) => console.error(`[unir fichas ${a.slug}]`, (e as Error).message));
      await this.seguimientos(a.id).catch((e) => console.error(`[seguimientos ${a.slug}]`, (e as Error).message));
      await this.recordatorios(a.id).catch((e) => console.error(`[recordatorios ${a.slug}]`, (e as Error).message));
      await this.trasVisitas(a.id).catch((e) => console.error(`[tras visita ${a.slug}]`, (e as Error).message));
      await this.resumenSiToca(a).catch((e) => console.error(`[resumen ${a.slug}]`, (e as Error).message));
    }
  }

  // ---------- Resumen diario ----------

  /** Envía el resumen del día si ya es la hora configurada y hoy no se ha enviado. Las agencias demo no lo reciben. */
  async resumenSiToca(a: Agencia) {
    const conf = a.config.resumen ?? { activo: true, hora: 8, para: "" };
    if (!conf.activo || a.modoDemo) return false;
    const ahora = this.opciones.ahora();
    const zona = a.config.horarioVisitas.zonaHoraria;
    const horaLocal = Number(new Intl.DateTimeFormat("en-GB", { timeZone: zona, hour: "2-digit", hourCycle: "h23" }).format(ahora));
    if (horaLocal < conf.hora) return false;
    if (!(await this.agencias.reservarResumen(a.id, fechaLocal(ahora, zona)))) return false;
    await this.enviarResumen(a.id);
    return true;
  }

  /** Construye el resumen y lo manda por email. Devuelve a quién se envió (vacío si no hay destinatarios). */
  async enviarResumen(agenciaId: string): Promise<string[]> {
    const agencia = await this.agencias.porId(agenciaId);
    if (!agencia) return [];
    const repo = this.repo(agenciaId);
    const [leads, visitas, inmuebles, comerciales, solicitudes] = await Promise.all([repo.leads(500), repo.visitas(), repo.inmuebles(), repo.comerciales(), repo.solicitudes(true)]);
    let para = (agencia.config.resumen?.para ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!para.length) {
      const admins = await this.db.query("select email from usuarios where agencia_id = $1 and rol = 'admin'", [agenciaId]);
      para = admins.map((f) => f.email);
    }
    if (!para.length) return [];
    const whatsapp = agencia.whatsappModo === "compartido" ? { porRevisar: await repo.contarPorRevisar(), sinClasificar: await repo.contarContactosPendientes() } : undefined;
    const r = construirResumen({ agencia, leads, visitas, inmuebles, comerciales, solicitudes, whatsapp, ahora: this.opciones.ahora(), urlPanel: `${entorno.urlBase}/app?agencia=${agenciaId}` });
    await this.correo({ para: para.join(", "), asunto: r.asunto, texto: r.texto, nombreRemitente: `Asistente de ${agencia.nombre}` });
    return para;
  }

  /**
   * Recordatorio al cliente antes de su visita, con un texto fijo (sin modelo). En WhatsApp,
   * fuera de la ventana de 24 h se usa la plantilla aprobada; si no hay forma de enviarlo, se pasa.
   */
  async recordatorios(agenciaId: string) {
    const ctx = await this.contexto(agenciaId);
    const conf = ctx.agencia.config.recordatorios ?? { horasAntes: 24, plantilla: "recordatorio_visita" };
    if (!conf.horasAntes) return [];
    const enviados: string[] = [];
    for (const v of await ctx.repo.visitasParaRecordar(this.opciones.ahora(), conf.horasAntes)) {
      const lead = await ctx.repo.lead(v.leadId);
      if (!lead) continue;
      await ctx.repo.marcarRecordatorio(v.id); // antes de enviar: un fallo no provoca reenvíos cada minuto
      const zona = ctx.agencia.config.horarioVisitas.zonaHoraria;
      const cuando = diaYHora(new Date(v.inicio), zona);
      const inm = ctx.inmuebles.find((i) => i.ref === v.ref);
      const comercial = ctx.comerciales.find((c) => c.id === v.comercialId);
      const nombre = lead.nombre?.split(" ")[0];
      const texto = [
        v.ref === REF_VALORACION
          ? `Hola${nombre ? " " + nombre : ""}, te recuerdo que el *${cuando}* vamos a tu vivienda para la valoración${lead.cualificacion.propietario_direccion ? ` (${lead.cualificacion.propietario_direccion})` : ""}.`
          : `Hola${nombre ? " " + nombre : ""}, te recuerdo tu visita a *${inm?.titulo ?? v.ref}* el *${cuando}*.`,
        inm?.direccion ? `Dirección: ${inm.direccion}.` : "",
        comercial ? `Te atenderá ${comercial.nombre}${comercial.telefono ? ` (${comercial.telefono})` : ""}.` : "",
        "Si no puedes venir, contéstame y buscamos otro hueco.",
      ].filter(Boolean).join(" ");
      try {
        await this.encolar(lead.id, async () => {
          if (lead.canal === "telegram" && lead.telegramChatId) return this.enviar(ctx, lead.id, texto, "telegram");
          if (esSocial(lead.canal) && idSocial(lead, lead.canal) && !this.fueraDeVentana(lead)) return this.enviar(ctx, lead.id, texto, lead.canal);
          if (esSocial(lead.canal) && !lead.telefono && !lead.email) {
            throw new Error(`han pasado más de 24 h desde su último mensaje por ${NOMBRE_SOCIAL[lead.canal]} y no hay teléfono ni email`);
          }
          if (lead.telefono && (lead.canal === "whatsapp" || !lead.email)) {
            if (!this.fueraDeVentana(lead, "whatsapp")) return this.enviar(ctx, lead.id, texto, "whatsapp");
            if (ctx.agencia.config.whatsapp.plantillas[conf.plantilla]) return this.enviarPlantilla(ctx, lead, conf.plantilla, [cuando], v.ref);
          }
          if (lead.email) return this.enviar(ctx, lead.id, texto.replace(/\*/g, ""), "email");
        });
        enviados.push(v.id);
      } catch (e) {
        const motivo = (e as Error).message;
        console.error(`[recordatorio ${ctx.agencia.slug}]`, motivo);
        await this.envioFallido(ctx, lead, `No se ha podido enviar el recordatorio de la visita del ${cuando} a ${lead.nombre ?? "un contacto"} (${motivo}). Confírmale tú la visita.`, motivo);
      }
    }
    return enviados;
  }

  /**
   * Unas horas después de la visita, el asistente pregunta qué le pareció. Si el cliente ya ha
   * escrito después de la visita, no hace falta. En WhatsApp fuera de las 24 h se usa la plantilla
   * «opinion_visita» si está aprobada; si no, se pide al comercial que le pregunte él.
   */
  async trasVisitas(agenciaId: string) {
    const ctx = await this.contexto(agenciaId);
    // Las agencias creadas antes de esta función no lo tienen en la configuración: 3 h por defecto
    const horas = ctx.agencia.config.trasVisita?.horasDespues ?? 3;
    if (!horas) return [];
    const preguntadas: string[] = [];
    for (const v of await ctx.repo.visitasParaOpinion(this.opciones.ahora(), horas)) {
      await ctx.repo.marcarOpinionPedida(v.id); // antes de enviar: un fallo no repite la pregunta cada minuto
      const lead = await ctx.repo.lead(v.leadId);
      if (!lead) continue;
      if (lead.mensajes.some((m) => m.de === "lead" && new Date(m.en).getTime() > new Date(v.fin).getTime())) continue;
      const inm = ctx.inmuebles.find((i) => i.ref === v.ref);
      const comercial = ctx.comerciales.find((c) => c.id === v.comercialId);
      try {
        await this.encolar(lead.id, async () => {
          if (esSocial(lead.canal) && this.fueraDeVentana(lead)) {
            await ctx.repo.crearAviso({
              comercialId: v.comercialId,
              leadId: lead.id,
              tipo: "visita",
              urgencia: "normal",
              texto: `Pregunta tú a ${lead.nombre ?? "el contacto"} qué le pareció ${v.ref}: han pasado más de 24 h desde su último mensaje por ${NOMBRE_SOCIAL[lead.canal]} y Meta ya no deja escribirle por ahí.`,
            });
            return;
          }
          if (lead.canal === "whatsapp" && this.fueraDeVentana(lead)) {
            if (!ctx.agencia.config.whatsapp.plantillas[PLANTILLA_OPINION]) {
              await ctx.repo.crearAviso({
                comercialId: v.comercialId,
                leadId: lead.id,
                tipo: "visita",
                urgencia: "normal",
                texto: `Pregunta tú a ${lead.nombre ?? "el contacto"} qué le pareció ${v.ref}: por WhatsApp no se le puede escribir sin la plantilla «${PLANTILLA_OPINION}».`,
              });
              return;
            }
            await this.enviarPlantilla(ctx, lead, PLANTILLA_OPINION, [], v.ref);
            return;
          }
          if (!tiene(ctx.agencia, "ia_autonoma")) {
            // Sin respuesta automática, la pregunta la hace una persona
            await ctx.repo.crearAviso({ comercialId: v.comercialId, leadId: lead.id, tipo: "visita", urgencia: "normal", texto: `Pregunta a ${lead.nombre ?? "el contacto"} qué le pareció ${v.ref}.` });
            return;
          }
          const agente = new Agente(ctx, this.llamar);
          await this.turnoYEnviar(
            ctx,
            lead.id,
            `${agente.cabecera(lead.canal)}
[Evento interno: hace unas horas fue su visita a ${v.ref}${inm ? ` (${inm.titulo})` : ""}${comercial ? ` con ${comercial.nombre}` : ""}. Escríbele un mensaje breve preguntando qué le pareció. No propongas nada todavía. Cuando conteste, usa registrar_opinion_visita.]`,
            lead.canal,
          );
        });
        preguntadas.push(v.id);
      } catch (e) {
        const motivo = (e as Error).message;
        console.error(`[tras visita ${ctx.agencia.slug}]`, motivo);
        await this.envioFallido(ctx, lead, `No se ha podido preguntar a ${lead.nombre ?? "un contacto"} qué le pareció la visita a ${v.ref} (${motivo}). Pregúntale tú.`, motivo);
      }
    }
    return preguntadas;
  }

  /** Envía el siguiente seguimiento a quien lleve el tiempo configurado sin responder. `forzar` ignora los tiempos (demo). */
  async seguimientos(agenciaId: string, forzar = false) {
    const ctx = await this.contexto(agenciaId);
    // Seguimiento automático: solo en los planes que lo incluyen
    if (!tiene(ctx.agencia, "seguimiento_auto")) return [];
    const tiempos = ctx.agencia.config.seguimientos.minutosTrasSilencio;
    const ahora = this.opciones.ahora().getTime();
    const enviados: string[] = [];
    for (const id of await ctx.repo.candidatosSeguimiento()) {
      if (this.pendientes.has(id) || this.colas.has(id)) continue;
      const lead = (await ctx.repo.lead(id))!;
      if (lead.seguimientosEnviados >= tiempos.length || !lead.ultimoMensajeAgenteEn) continue;
      if (lead.pausaHasta && Date.parse(lead.pausaHasta) > ahora) continue; // hoy lo lleva el dueño desde el móvil
      if (lead.mensajes.at(-1)?.de === "lead") continue;
      const espera = tiempos[lead.seguimientosEnviados] * 60_000 * entorno.escalaSeguimientos;
      if (!forzar && ahora - Date.parse(lead.ultimoMensajeAgenteEn) < espera) continue;
      try {
        await this.encolar(id, () => this.unSeguimiento(ctx, lead, tiempos));
        enviados.push(id);
      } catch (e) {
        // Un contacto que falla (p. ej. plantilla rechazada por Meta) no debe frenar a los demás
        const motivo = (e as Error).message;
        console.error(`[seguimiento ${ctx.agencia.slug}]`, motivo);
        await this.envioFallido(ctx, lead, `No se ha podido enviar el seguimiento a ${lead.nombre ?? "un contacto"} (${motivo}). Escríbele tú.`, motivo);
      }
    }
    return enviados;
  }

  /** Un envío automático no ha salido: aviso al comercial y una incidencia automática para SuarEx. */
  private async envioFallido(ctx: Ctx, lead: Lead, texto: string, motivo: string) {
    await ctx.repo
      .crearAviso({ comercialId: lead.comercialId, leadId: lead.id, tipo: "humano", urgencia: "alta", texto })
      .catch((e) => console.error("[avisos]", (e as Error).message));
    if (/whatsapp/i.test(motivo)) {
      await this.fallo(ctx.agencia.id, "whatsapp-envio", "WhatsApp rechaza mensajes automáticos", `Último error: ${motivo}. Revisa las plantillas aprobadas y el token en Meta.`);
    }
  }

  private async unSeguimiento(ctx: Ctx, lead: Lead, tiempos: number[]) {
    const n = lead.seguimientosEnviados + 1;
    await ctx.repo.actualizarLead(lead.id, { seguimientosEnviados: n });
    // Messenger e Instagram no tienen plantillas: pasadas 24 h ya no se le puede escribir por ahí
    if (esSocial(lead.canal) && this.fueraDeVentana(lead)) return;
    if (lead.canal === "whatsapp" && this.fueraDeVentana(lead)) {
      // Fuera de la ventana de 24 h, WhatsApp solo permite plantillas aprobadas
      await this.enviarPlantilla(ctx, lead, ctx.agencia.config.seguimientos.plantillaFueraDeVentana);
      return;
    }
    const horas = Math.round((this.opciones.ahora().getTime() - Date.parse(lead.ultimoMensajeAgenteEn!)) / 3_600_000);
    const agente = new Agente(ctx, this.llamar);
    await this.turnoYEnviar(
      ctx,
      lead.id,
      `${agente.cabecera(lead.canal)}
[Evento interno: el contacto no ha respondido a tu último mensaje (hace unas ${horas} h). Es el seguimiento ${n} de ${tiempos.length}. Escribe un seguimiento breve y útil, sin presionar: retoma lo último que hablasteis y, si encaja, propón una visita o una alternativa.${n === tiempos.length ? " Es el último: despídete dejando la puerta abierta." : ""}]`,
      lead.canal,
    );
  }
}

export type { Agencia };

/** Foto o PDF del contacto que se pasa al modelo en el turno. */
export interface ArchivoParaModelo {
  mime: string;
  base64: string;
  nombre?: string;
}
const IMAGENES_MODELO = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const MAX_IMAGEN_MODELO = 5 * 1024 * 1024;
const MAX_PDF_MODELO = 8 * 1024 * 1024;

/**
 * Plantillas que el equipo puede enviar a mano: las que solo usan {{1}} (nombre) y {{2}} (piso).
 * Las de recordatorio o novedad llevan datos que pone la app en su momento.
 */
export function plantillasParaEquipo(config: Agencia["config"]) {
  return Object.entries(config.whatsapp.plantillas)
    .filter(([, texto]) => Math.max(0, ...[...texto.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]))) <= 2)
    .map(([nombre, texto]) => ({ nombre, texto }));
}

/** Una acción que el plan de la agencia no incluye: el panel responde 403 con el plan necesario. */
export class ErrorDePlan extends Error {
  constructor(public funcion: import("./planes.js").Funcion) {
    super(`Tu plan no incluye esta función. Está disponible en el plan ${PLANES[planMinimo(funcion)].nombre}.`);
  }
}
