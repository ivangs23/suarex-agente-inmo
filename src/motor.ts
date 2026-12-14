import type { Agente } from "./agente.js";
import type { Contexto } from "./herramientas.js";
import type { Canal, Lead } from "./store.js";
import { entorno } from "./config.js";
import * as canales from "./canales.js";
import type { LeadPortal } from "./portal.js";

const VENTANA_WHATSAPP_MS = 24 * 3_600_000;

/**
 * Orquesta la entrada de mensajes, la cola por contacto, los envíos por canal,
 * los seguimientos automáticos y el paso a una persona.
 */
export class Motor {
  private colas = new Map<string, Promise<unknown>>();
  private pendientes = new Map<string, string[]>();
  private temporizadores = new Map<string, NodeJS.Timeout>();
  private intervalo: NodeJS.Timeout | null = null;

  constructor(
    private ctx: Contexto,
    private agente: Agente,
    private opciones: { agruparMs: number } = { agruparMs: entorno.agruparMs },
  ) {}

  private get store() {
    return this.ctx.store;
  }

  /** Ejecuta trabajo de un mismo contacto en orden, sin solapar turnos. */
  private encolar<T>(leadId: string, trabajo: () => Promise<T>): Promise<T> {
    const previa = this.colas.get(leadId) ?? Promise.resolve();
    const siguiente = previa.then(trabajo, trabajo);
    this.colas.set(leadId, siguiente.catch(() => undefined));
    return siguiente;
  }

  /** Espera a que termine todo lo pendiente (útil en tests y al apagar). */
  async esperar() {
    for (const t of this.temporizadores.values()) clearTimeout(t);
    const ids = [...this.temporizadores.keys()];
    this.temporizadores.clear();
    await Promise.all(ids.map((id) => this.procesar(id)));
    await Promise.all([...this.colas.values()]);
  }

  // ---------- Entradas ----------

  recibirWhatsApp(e: { telefono: string; nombre?: string; texto: string }) {
    let lead = this.store.buscarLead({ telefono: e.telefono });
    if (!lead) {
      lead = this.store.crearLead({ canal: "whatsapp", origen: "whatsapp", telefono: e.telefono, nombre: e.nombre });
    } else if (lead.canal !== "whatsapp") {
      this.store.actualizarLead(lead.id, { canal: "whatsapp" });
    }
    if (/^\s*(baja|stop)\s*$/i.test(e.texto)) {
      this.store.anadirMensaje(lead.id, { de: "lead", canal: "whatsapp", texto: e.texto });
      this.store.actualizarLead(lead.id, { estado: "descartado", notas: "Pidió no recibir más mensajes" });
      return lead;
    }
    this.store.anadirMensaje(lead.id, { de: "lead", canal: "whatsapp", texto: e.texto });
    this.trasMensajeDelContacto(lead.id, e.texto);
    return lead;
  }

  recibirEmail(e: { de: string; nombre?: string; asunto: string; texto: string }) {
    let lead = this.store.buscarLead({ email: e.de });
    if (!lead) lead = this.store.crearLead({ canal: "email", origen: "email", email: e.de, nombre: e.nombre, asuntoEmail: e.asunto });
    else this.store.actualizarLead(lead.id, { canal: "email", asuntoEmail: lead.asuntoEmail ?? e.asunto });
    this.store.anadirMensaje(lead.id, { de: "lead", canal: "email", texto: e.texto, asunto: e.asunto });
    this.trasMensajeDelContacto(lead.id, `Asunto: ${e.asunto}\n${e.texto}`);
    return lead;
  }

  /** Lead que llega por el email de aviso de un portal: se responde ya, sin esperar. */
  async recibirLeadPortal(d: LeadPortal, emailOriginal: { asunto: string; texto: string }) {
    let lead = this.store.buscarLead({ telefono: d.telefono, email: d.email });
    const inmueble = this.ctx.inmuebles.find((i) => i.ref === d.ref);
    if (!lead) {
      lead = this.store.crearLead({
        canal: "email",
        origen: d.portal,
        nombre: d.nombre,
        email: d.email,
        telefono: d.telefono,
        inmuebleRef: inmueble?.ref,
        comercialId: inmueble?.comercial,
        asuntoEmail: `Tu consulta sobre ${inmueble?.titulo ?? "nuestro inmueble"}${inmueble ? " (" + inmueble.ref + ")" : ""}`,
      });
    }
    this.store.anadirMensaje(lead.id, { de: "lead", canal: "email", texto: emailOriginal.texto, asunto: emailOriginal.asunto });
    const contexto = `${this.agente.cabecera("email")}
[Evento interno: nuevo contacto desde el portal ${d.portal} por el inmueble ${d.ref ?? "(sin referencia)"}. Respóndele por email. Datos que dejó: nombre ${d.nombre ?? "-"}, email ${d.email ?? "-"}, teléfono ${d.telefono ?? "-"}. Si tiene teléfono, el sistema le enviará además un WhatsApp para que pueda seguir por ahí si lo prefiere.]
Mensaje del contacto: ${d.mensaje || "(sin mensaje)"}`;
    const id = lead.id;
    await this.encolar(id, async () => {
      await this.turnoYEnviar(id, contexto, "email");
      const actual = this.store.lead(id)!;
      if (actual.telefono && this.ctx.agencia.whatsapp.primerContactoTrasLeadDePortal && actual.estado !== "humano") {
        await this.enviarPlantilla(actual, this.ctx.agencia.whatsapp.plantillaPrimerContacto);
      }
    });
    return this.store.lead(id)!;
  }

  private trasMensajeDelContacto(leadId: string, texto: string) {
    const lead = this.store.lead(leadId)!;
    if (lead.estado === "humano" || lead.estado === "descartado") {
      if (lead.estado === "humano") {
        this.store.crearAviso({ comercialId: lead.comercialId, leadId, tipo: "humano", urgencia: "alta", texto: `Nuevo mensaje de ${lead.nombre ?? "un contacto"} (lo llevas tú): ${texto.slice(0, 200)}` });
      }
      return;
    }
    // Reinicia los seguimientos: el contacto ha vuelto a escribir
    this.store.actualizarLead(leadId, { seguimientosEnviados: 0 });
    this.pendientes.set(leadId, [...(this.pendientes.get(leadId) ?? []), texto]);
    clearTimeout(this.temporizadores.get(leadId));
    // Agrupa varios mensajes seguidos antes de responder, como haría una persona
    this.temporizadores.set(
      leadId,
      setTimeout(() => {
        this.temporizadores.delete(leadId);
        this.procesar(leadId).catch((err) => console.error("[motor]", err));
      }, this.opciones.agruparMs),
    );
  }

  private procesar(leadId: string) {
    return this.encolar(leadId, async () => {
      const textos = this.pendientes.get(leadId) ?? [];
      this.pendientes.delete(leadId);
      if (!textos.length) return;
      const lead = this.store.lead(leadId)!;
      if (lead.estado === "humano" || lead.estado === "descartado") return;
      await this.turnoYEnviar(leadId, `${this.agente.cabecera(lead.canal)}\n${textos.join("\n")}`, lead.canal);
    });
  }

  private async turnoYEnviar(leadId: string, texto: string, canal: Canal) {
    try {
      const r = await this.agente.turno(leadId, texto);
      if (r.rechazado) {
        await this.enviar(leadId, "Gracias por tu mensaje. Un compañero de la agencia te responde en breve.", canal);
        this.store.actualizarLead(leadId, { estado: "humano" });
        this.store.crearAviso({ leadId, comercialId: this.store.lead(leadId)?.comercialId, tipo: "humano", urgencia: "alta", texto: "El asistente no ha podido responder a este contacto. Revisa la conversación." });
        return;
      }
      if (r.texto) await this.enviar(leadId, r.texto, canal);
      if (r.herramientas.includes("agendar_visita")) canales.notificarCrm("visita_agendada", this.store.lead(leadId));
    } catch (err) {
      console.error("[agente] error:", err);
      this.store.anadirMensaje(leadId, { de: "sistema", canal, texto: `Error del asistente: ${(err as Error).message}` });
      this.store.crearAviso({ leadId, comercialId: this.store.lead(leadId)?.comercialId, tipo: "humano", urgencia: "alta", texto: "El asistente ha fallado al responder a este contacto. Contéstale tú." });
    }
  }

  // ---------- Salidas ----------

  async enviar(leadId: string, texto: string, canal: Canal, de: "agente" | "comercial" = "agente") {
    const lead = this.store.lead(leadId)!;
    if (canal === "whatsapp") {
      if (!lead.telefono) throw new Error("El contacto no tiene teléfono");
      await canales.whatsappTexto(lead.telefono, texto);
      this.store.anadirMensaje(leadId, { de, canal, texto });
    } else {
      if (!lead.email) throw new Error("El contacto no tiene email");
      // Por si el modelo añade una línea «Asunto: ...» al principio del cuerpo
      texto = texto.replace(/^\s*asunto:[^\n]*\n+/i, "");
      const asunto = lead.asuntoEmail?.startsWith("Re:") ? lead.asuntoEmail : `Re: ${lead.asuntoEmail ?? "Tu consulta"}`;
      await canales.enviarEmail(lead.email, asunto, texto);
      this.store.anadirMensaje(leadId, { de, canal, texto, asunto });
    }
    canales.notificarCrm("mensaje_enviado", { leadId, canal, texto });
  }

  private async enviarPlantilla(lead: Lead, nombre: string) {
    const inmueble = this.ctx.inmuebles.find((i) => i.ref === lead.inmuebleRef);
    const parametros = [lead.nombre?.split(" ")[0] ?? "", inmueble ? inmueble.titulo.replace(/^Alquiler: /, "el ") : "el inmueble"];
    const plantilla = this.ctx.agencia.whatsapp.plantillas[nombre] ?? "";
    await canales.whatsappPlantilla(lead.telefono!, nombre, parametros);
    this.store.anadirMensaje(lead.id, { de: "agente", canal: "whatsapp", texto: canales.rellenarPlantilla(plantilla, parametros), plantilla: nombre });
  }

  fueraDeVentana(lead: Lead) {
    const ultimo = lead.ultimoMensajeLeadEn ? Date.parse(lead.ultimoMensajeLeadEn) : 0;
    // La ventana de 24 h solo se abre cuando el contacto escribe por WhatsApp
    const escribioPorWhatsApp = lead.mensajes.some((m) => m.de === "lead" && m.canal === "whatsapp");
    return !escribioPorWhatsApp || this.ctx.ahora().getTime() - ultimo > VENTANA_WHATSAPP_MS;
  }

  // ---------- Persona al mando ----------

  async responderComoComercial(leadId: string, texto: string) {
    const lead = this.store.lead(leadId)!;
    await this.enviar(leadId, texto, lead.canal, "comercial");
    this.store.anadirHistorial(leadId, { role: "user", content: [{ type: "text", text: `[Evento interno: un comercial de la agencia ha escrito al contacto: «${texto}»]` }] });
    this.store.anadirHistorial(leadId, { role: "assistant", content: [{ type: "text", text: "(Anotado. Sigo en pausa mientras lo lleva el comercial.)" }] });
  }

  devolverAlAgente(leadId: string) {
    this.store.actualizarLead(leadId, { estado: "conversando" });
  }

  // ---------- Seguimientos ----------

  iniciarSeguimientos(cadaMs = 60_000) {
    this.intervalo = setInterval(() => this.seguimientos().catch((e) => console.error("[seguimientos]", e)), Math.max(1000, cadaMs * entorno.escalaSeguimientos));
  }

  detener() {
    if (this.intervalo) clearInterval(this.intervalo);
    for (const t of this.temporizadores.values()) clearTimeout(t);
  }

  /** Envía el siguiente seguimiento a quien lleve el tiempo configurado sin responder. `forzar` ignora los tiempos (para la demo). */
  async seguimientos(forzar = false) {
    const tiempos = this.ctx.agencia.seguimientos.minutosTrasSilencio;
    const ahora = this.ctx.ahora().getTime();
    const enviados: string[] = [];
    for (const lead of this.store.leads()) {
      if (!["nuevo", "conversando", "cualificado"].includes(lead.estado)) continue;
      if (lead.seguimientosEnviados >= tiempos.length || !lead.ultimoMensajeAgenteEn) continue;
      const ultimo = lead.mensajes.at(-1);
      if (!ultimo || ultimo.de === "lead" || this.pendientes.has(lead.id)) continue;
      const espera = tiempos[lead.seguimientosEnviados] * 60_000 * entorno.escalaSeguimientos;
      if (!forzar && ahora - Date.parse(lead.ultimoMensajeAgenteEn) < espera) continue;
      enviados.push(lead.id);
      await this.encolar(lead.id, () => this.unSeguimiento(lead.id, tiempos));
    }
    return enviados;
  }

  private async unSeguimiento(leadId: string, tiempos: number[]) {
    const lead = this.store.lead(leadId)!;
    const n = lead.seguimientosEnviados + 1;
    this.store.actualizarLead(leadId, { seguimientosEnviados: n });
    if (lead.canal === "whatsapp" && this.fueraDeVentana(lead)) {
      // Fuera de la ventana de 24 h, WhatsApp solo permite plantillas aprobadas
      await this.enviarPlantilla(lead, this.ctx.agencia.seguimientos.plantillaFueraDeVentana);
      return;
    }
    const horas = Math.round((this.ctx.ahora().getTime() - Date.parse(lead.ultimoMensajeAgenteEn!)) / 3_600_000);
    await this.turnoYEnviar(
      leadId,
      `${this.agente.cabecera(lead.canal)}
[Evento interno: el contacto no ha respondido a tu último mensaje (hace unas ${horas} h). Es el seguimiento ${n} de ${tiempos.length}. Escribe un seguimiento breve y útil, sin presionar: retoma lo último que hablasteis y, si encaja, propón una visita o una alternativa.${n === tiempos.length ? " Es el último: despídete dejando la puerta abierta." : ""}]`,
      lead.canal,
    );
  }
}
