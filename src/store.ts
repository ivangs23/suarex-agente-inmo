import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type Anthropic from "@anthropic-ai/sdk";

export type Canal = "whatsapp" | "email";
export type EstadoLead = "nuevo" | "conversando" | "cualificado" | "visita_agendada" | "humano" | "descartado";

export interface MensajeVisible {
  id: string;
  de: "lead" | "agente" | "comercial" | "sistema";
  canal: Canal;
  texto: string;
  en: string;
  asunto?: string;
  plantilla?: string; // nombre de la plantilla de WhatsApp si se envió fuera de la ventana de 24 h
}

export interface Lead {
  id: string;
  nombre?: string;
  telefono?: string;
  email?: string;
  canal: Canal;
  origen: string; // whatsapp, idealista, fotocasa, web...
  inmuebleRef?: string;
  estado: EstadoLead;
  temperatura?: "caliente" | "templado" | "frio";
  cualificacion: Record<string, string>;
  notas?: string;
  comercialId?: string;
  creadoEn: string;
  primeraRespuestaEn?: string;
  ultimoMensajeLeadEn?: string;
  ultimoMensajeAgenteEn?: string;
  seguimientosEnviados: number;
  asuntoEmail?: string;
  mensajes: MensajeVisible[];
  /** Historial que ve el modelo. Solo se añade al final: no se reescribe nunca. */
  historial: Anthropic.Beta.Messages.BetaMessageParam[];
}

export interface Visita {
  id: string;
  leadId: string;
  ref: string;
  comercialId: string;
  inicio: string;
  fin: string;
  estado: "agendada" | "cancelada";
  creadaEn: string;
}

export interface Aviso {
  id: string;
  comercialId?: string;
  leadId: string;
  tipo: "resumen" | "visita" | "humano" | "captacion";
  urgencia: "normal" | "alta";
  texto: string;
  en: string;
}

interface Datos {
  leads: Lead[];
  visitas: Visita[];
  avisos: Aviso[];
}

export class Store extends EventEmitter {
  private datos: Datos;
  /** Reloj usado para las marcas de tiempo (sustituible en tests). */
  reloj: () => Date = () => new Date();

  constructor(private archivo: string | null) {
    super();
    this.datos = { leads: [], visitas: [], avisos: [] };
    if (archivo && fs.existsSync(archivo)) {
      this.datos = JSON.parse(fs.readFileSync(archivo, "utf8"));
    }
  }

  private guardar(evento: string, payload: unknown) {
    if (this.archivo) {
      fs.mkdirSync(path.dirname(this.archivo), { recursive: true });
      const tmp = this.archivo + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(this.datos, null, 1));
      fs.renameSync(tmp, this.archivo);
    }
    this.emit("cambio", { evento, payload });
  }

  reiniciar() {
    this.datos = { leads: [], visitas: [], avisos: [] };
    this.guardar("reinicio", null);
  }

  leads() {
    return this.datos.leads;
  }
  visitas() {
    return this.datos.visitas.filter((v) => v.estado === "agendada");
  }
  avisos() {
    return this.datos.avisos;
  }

  lead(id: string) {
    return this.datos.leads.find((l) => l.id === id);
  }

  buscarLead(por: { telefono?: string; email?: string }) {
    const tel = por.telefono ? normalizarTelefono(por.telefono) : undefined;
    const email = por.email?.toLowerCase();
    return this.datos.leads.find(
      (l) =>
        l.estado !== "descartado" &&
        ((tel && l.telefono && normalizarTelefono(l.telefono) === tel) || (email && l.email?.toLowerCase() === email)),
    );
  }

  crearLead(datos: Partial<Lead> & Pick<Lead, "canal" | "origen">): Lead {
    const lead: Lead = {
      id: randomUUID().slice(0, 8),
      estado: "nuevo",
      cualificacion: {},
      creadoEn: this.reloj().toISOString(),
      seguimientosEnviados: 0,
      mensajes: [],
      historial: [],
      ...datos,
    };
    this.datos.leads.unshift(lead);
    this.guardar("lead", lead.id);
    return lead;
  }

  actualizarLead(id: string, cambios: Partial<Lead>) {
    const lead = this.lead(id);
    if (!lead) throw new Error(`Lead ${id} no existe`);
    Object.assign(lead, cambios);
    this.guardar("lead", id);
    return lead;
  }

  anadirMensaje(id: string, m: Omit<MensajeVisible, "id" | "en"> & { en?: string }) {
    const lead = this.lead(id);
    if (!lead) throw new Error(`Lead ${id} no existe`);
    const msg: MensajeVisible = { id: randomUUID().slice(0, 8), en: this.reloj().toISOString(), ...m };
    lead.mensajes.push(msg);
    if (m.de === "lead") lead.ultimoMensajeLeadEn = msg.en;
    if (m.de === "agente" || m.de === "comercial") {
      lead.ultimoMensajeAgenteEn = msg.en;
      lead.primeraRespuestaEn ??= msg.en;
    }
    this.guardar("mensaje", { leadId: id, mensaje: msg });
    return msg;
  }

  anadirHistorial(id: string, ...mensajes: Anthropic.Beta.Messages.BetaMessageParam[]) {
    const lead = this.lead(id);
    if (!lead) throw new Error(`Lead ${id} no existe`);
    lead.historial.push(...mensajes);
    this.guardar("historial", id);
  }

  crearVisita(v: Omit<Visita, "id" | "estado" | "creadaEn">): Visita {
    const visita: Visita = { id: randomUUID().slice(0, 8), estado: "agendada", creadaEn: this.reloj().toISOString(), ...v };
    this.datos.visitas.push(visita);
    this.guardar("visita", visita);
    return visita;
  }

  cancelarVisita(id: string) {
    const v = this.datos.visitas.find((x) => x.id === id);
    if (v) v.estado = "cancelada";
    this.guardar("visita", v);
    return v;
  }

  crearAviso(a: Omit<Aviso, "id" | "en">): Aviso {
    const aviso: Aviso = { id: randomUUID().slice(0, 8), en: this.reloj().toISOString(), ...a };
    this.datos.avisos.unshift(aviso);
    this.guardar("aviso", aviso);
    return aviso;
  }
}

export function normalizarTelefono(t: string) {
  const d = t.replace(/[^\d]/g, "");
  return d.length === 9 ? "34" + d : d;
}
