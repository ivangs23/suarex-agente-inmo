// Asistente interno: la dueña y los comerciales le escriben al bot de la agencia por Telegram
// para consultar su día, buscar clientes, cambiar el estado de un piso o preparar respuestas.
// Nunca escribe a un cliente sin que la persona lo confirme en un mensaje posterior.

import type Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { conConsumo, type LlamadaModelo } from "./agente.js";
import type { Db } from "./db/index.js";
import type { Repo } from "./repo.js";
import type { Agencia, Comercial, Inmueble, Lead, Usuario } from "./tipos.js";
import { entorno } from "./config.js";
import { construirResumen } from "./resumen.js";
import { fechaLocal, legible, sumarDias } from "./tiempo.js";
import { formatoPrecio } from "./prompt.js";

type Tool = Anthropic.Beta.Messages.BetaTool;
type Mensaje = Anthropic.Beta.Messages.BetaMessageParam;

/** Mensajes de texto (usuario y asistente) que se guardan entre turnos. */
const MAX_HISTORIAL = 30;
const MAX_VUELTAS = 8;

export interface Borrador {
  id: string;
  leadId: string;
  texto: string;
  turno: number;
}

/** Lo que el asistente interno necesita para un turno. Las acciones las hace el motor. */
export interface ContextoInterno {
  agencia: Agencia;
  usuario: Usuario;
  comerciales: Comercial[];
  inmuebles: Inmueble[];
  repo: Repo;
  ahora: () => Date;
  urlPanel: string;
  enviarAlContacto: (leadId: string, texto: string) => Promise<void>;
  tomarConversacion: (leadId: string) => Promise<void>;
  devolverAlAsistente: (leadId: string) => Promise<void>;
}

const ESTADOS_INMUEBLE = ["disponible", "reservado", "vendido", "alquilado"] as const;

export const herramientasInternas: Tool[] = [
  {
    name: "resumen_del_dia",
    description: "Resumen de hoy: contactos nuevos de las últimas 24 h, visitas de hoy y próximas, quién necesita a una persona y pisos sin interés.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "ver_visitas",
    description: "Lista las visitas agendadas entre dos fechas (AAAA-MM-DD, ambas incluidas). Por defecto, de hoy a dentro de 7 días.",
    input_schema: {
      type: "object",
      properties: { desde: { type: "string" }, hasta: { type: "string" }, solo_mias: { type: "boolean", description: "Solo las del comercial de quien pregunta" } },
      additionalProperties: false,
    },
  },
  {
    name: "buscar_contactos",
    description:
      "Busca contactos por nombre, teléfono, email o referencia de piso, o por estado. Sin filtros devuelve los más recientes. Devuelve como mucho 15, con su id.",
    input_schema: {
      type: "object",
      properties: {
        texto: { type: "string" },
        estado: { type: "string", enum: ["nuevo", "conversando", "cualificado", "visita_agendada", "humano", "descartado"] },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ver_contacto",
    description: "Ficha de un contacto por su id: datos, cualificación, visitas y los últimos mensajes de la conversación.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  },
  {
    name: "ver_inmueble",
    description: "Ficha de un piso por su referencia, con cuántos contactos ha tenido.",
    input_schema: { type: "object", properties: { ref: { type: "string" } }, required: ["ref"], additionalProperties: false },
  },
  {
    name: "cambiar_estado_inmueble",
    description: "Cambia el estado de un piso (disponible, reservado, vendido o alquilado). Solo administradores. Hazlo solo si la persona lo pide.",
    input_schema: {
      type: "object",
      properties: { ref: { type: "string" }, estado: { type: "string", enum: [...ESTADOS_INMUEBLE] } },
      required: ["ref", "estado"],
      additionalProperties: false,
    },
  },
  {
    name: "preparar_mensaje",
    description:
      "Prepara un borrador para enviar a un contacto. NO lo envía: devuelve el id del borrador. Enséñaselo a la persona tal cual y pregúntale si lo envías.",
    input_schema: {
      type: "object",
      properties: { contacto_id: { type: "string" }, texto: { type: "string" } },
      required: ["contacto_id", "texto"],
      additionalProperties: false,
    },
  },
  {
    name: "enviar_borrador",
    description:
      "Envía al contacto un borrador preparado antes. Solo cuando la persona haya confirmado expresamente en su último mensaje que lo envíes. Al enviarlo, el asistente deja de contestar a ese contacto y lo lleva la agencia.",
    input_schema: { type: "object", properties: { borrador_id: { type: "string" } }, required: ["borrador_id"], additionalProperties: false },
  },
  {
    name: "tomar_conversacion",
    description: "La agencia se queda la conversación con un contacto: el asistente deja de contestarle.",
    input_schema: { type: "object", properties: { contacto_id: { type: "string" } }, required: ["contacto_id"], additionalProperties: false },
  },
  {
    name: "devolver_al_asistente",
    description: "El asistente vuelve a atender a un contacto que llevaba la agencia.",
    input_schema: { type: "object", properties: { contacto_id: { type: "string" } }, required: ["contacto_id"], additionalProperties: false },
  },
];

function promptInterno(c: ContextoInterno): string {
  const zona = c.agencia.config.horarioVisitas.zonaHoraria;
  const rol = c.usuario.rol === "comercial" ? "comercial" : "administrador/a";
  const propio = c.comerciales.find((x) => x.id === c.usuario.comercialId);
  return [
    `Eres el asistente interno de ${c.agencia.nombre}, una inmobiliaria. Hablas por Telegram con ${c.usuario.nombre} (${rol}${propio ? `, es el comercial «${propio.nombre}»` : ""}), que trabaja en la agencia. No hablas con clientes.`,
    "Le ayudas a llevar el día: visitas, contactos que han escrito al asistente de clientes, el estado de los pisos y respuestas a clientes.",
    "Reglas:",
    "- Usa siempre las herramientas para consultar datos. No inventes nada: si no está en los datos, dilo.",
    "- Respuestas cortas y claras, en español, para leer en el móvil. Puedes usar *negrita* y listas con guiones.",
    "- Para escribir a un cliente: prepara el borrador con preparar_mensaje, enséñaselo tal cual y pregunta si lo envías. Solo llama a enviar_borrador si en su último mensaje te dice que sí.",
    "- Cambia el estado de un piso solo si te lo pide expresamente.",
    "- Cuando hables de un contacto, di su nombre y el piso, no el id.",
    `- Panel completo: ${c.urlPanel}`,
    `Hoy es ${legible(c.ahora(), zona)}, fecha ${fechaLocal(c.ahora(), zona)} (${zona}). Usa siempre fechas AAAA-MM-DD de este calendario:`,
    proximosDias(c.ahora(), zona),
  ].join("\n");
}

/** Los próximos 8 días con su fecha, para que «mañana» o «el jueves» se traduzcan sin equivocarse de año. */
function proximosDias(ahora: Date, zona: string): string {
  const hoy = fechaLocal(ahora, zona);
  const nombre = (ymd: string) => new Intl.DateTimeFormat("es-ES", { weekday: "long", timeZone: "UTC" }).format(new Date(`${ymd}T12:00:00Z`));
  return Array.from({ length: 8 }, (_, i) => {
    const d = sumarDias(hoy, i);
    return `- ${i === 0 ? "hoy" : i === 1 ? "mañana" : nombre(d)}: ${d}`;
  }).join("\n");
}

const quien = (l: Lead) => l.nombre || l.telefono || l.email || "sin nombre";
const ESQ = {
  ver_visitas: z.object({ desde: z.string().optional(), hasta: z.string().optional(), solo_mias: z.boolean().optional() }),
  buscar_contactos: z.object({ texto: z.string().optional(), estado: z.string().optional() }),
  id: z.object({ id: z.string() }),
  ref: z.object({ ref: z.string() }),
  estado: z.object({ ref: z.string(), estado: z.enum(ESTADOS_INMUEBLE) }),
  preparar: z.object({ contacto_id: z.string(), texto: z.string().min(1).max(2000) }),
  borrador: z.object({ borrador_id: z.string() }),
  contacto: z.object({ contacto_id: z.string() }),
};

export class AsistenteInterno {
  constructor(
    private db: Db,
    private llamar: LlamadaModelo,
  ) {}

  private async estado(usuarioId: string): Promise<{ turno: number; historial: Mensaje[]; borradores: Borrador[] }> {
    const [f] = await this.db.query("select turno, historial, borradores from chat_interno where usuario_id = $1", [usuarioId]);
    if (!f) return { turno: 0, historial: [], borradores: [] };
    const j = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
    return { turno: f.turno, historial: j(f.historial), borradores: j(f.borradores) };
  }

  private async guardar(usuarioId: string, e: { turno: number; historial: Mensaje[]; borradores: Borrador[] }) {
    await this.db.query(
      `insert into chat_interno (usuario_id, turno, historial, borradores, actualizado_en) values ($1, $2, $3, $4, now())
       on conflict (usuario_id) do update set turno = $2, historial = $3, borradores = $4, actualizado_en = now()`,
      [usuarioId, e.turno, JSON.stringify(e.historial.slice(-MAX_HISTORIAL)), JSON.stringify(e.borradores.slice(-10))],
    );
  }

  async olvidar(usuarioId: string) {
    await this.db.query("delete from chat_interno where usuario_id = $1", [usuarioId]);
  }

  /** Atiende un mensaje de alguien del equipo y devuelve la respuesta. */
  async turno(c: ContextoInterno, texto: string): Promise<string> {
    const est = await this.estado(c.usuario.id);
    est.turno += 1;
    // Entre turnos solo se guarda el texto: el bucle de herramientas de cada turno empieza limpio
    const mensajes: Mensaje[] = [...est.historial, { role: "user", content: [{ type: "text", text: texto }] }];
    let respuesta = "";
    const sistema = promptInterno(c);

    for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
      const resp = await conConsumo(this.llamar, c.repo)({
        model: entorno.modelo,
        max_tokens: 8000,
        system: [{ type: "text", text: sistema }],
        tools: herramientasInternas,
        messages: mensajes,
        output_config: { effort: entorno.esfuerzo },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      if (resp.stop_reason === "refusal") {
        respuesta = "No puedo ayudarte con eso. Prueba a pedírmelo de otra forma o míralo en el panel.";
        break;
      }
      mensajes.push({ role: "assistant", content: resp.content as Anthropic.Beta.Messages.BetaContentBlockParam[] });
      const usos = resp.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
      if (resp.stop_reason !== "tool_use" || !usos.length) {
        respuesta = resp.content
          .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();
        break;
      }
      const resultados: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
      for (const u of usos) {
        try {
          resultados.push({ type: "tool_result", tool_use_id: u.id, content: await this.ejecutar(c, est, u.name, u.input) });
        } catch (err) {
          resultados.push({ type: "tool_result", tool_use_id: u.id, content: (err as Error).message, is_error: true });
        }
      }
      mensajes.push({ role: "user", content: resultados });
    }
    if (!respuesta) respuesta = "No he podido terminar. Prueba a pedírmelo más concreto o míralo en el panel.";

    est.historial.push({ role: "user", content: [{ type: "text", text: texto }] }, { role: "assistant", content: [{ type: "text", text: respuesta }] });
    await this.guardar(c.usuario.id, est);
    return respuesta;
  }

  private async ejecutar(c: ContextoInterno, est: { turno: number; borradores: Borrador[] }, nombre: string, entrada: unknown): Promise<string> {
    const zona = c.agencia.config.horarioVisitas.zonaHoraria;
    const repo = c.repo;
    const leadOError = async (id: string) => {
      const l = await repo.lead(id);
      if (!l) throw new Error("No existe ese contacto. Búscalo con buscar_contactos.");
      return l;
    };
    switch (nombre) {
      case "resumen_del_dia": {
        const [leads, visitas] = await Promise.all([repo.leads(500), repo.visitas()]);
        return construirResumen({ agencia: c.agencia, leads, visitas, inmuebles: c.inmuebles, comerciales: c.comerciales, ahora: c.ahora(), urlPanel: c.urlPanel }).texto;
      }
      case "ver_visitas": {
        const p = ESQ.ver_visitas.parse(entrada);
        const hoy = fechaLocal(c.ahora(), zona);
        const desde = p.desde ?? hoy;
        const hasta = p.hasta ?? sumarDias(hoy, 7);
        const [visitas, leads] = await Promise.all([repo.visitas(), repo.leads(500)]);
        const lista = visitas
          .filter((v) => v.estado === "agendada")
          .filter((v) => {
            const d = fechaLocal(new Date(v.inicio), zona);
            return d >= desde && d <= hasta;
          })
          .filter((v) => !p.solo_mias || v.comercialId === c.usuario.comercialId)
          .sort((a, b) => a.inicio.localeCompare(b.inicio));
        if (!lista.length) return `No hay visitas agendadas entre ${desde} y ${hasta}.`;
        return lista
          .map((v) => {
            const l = leads.find((x) => x.id === v.leadId);
            const i = c.inmuebles.find((x) => x.ref === v.ref);
            const com = c.comerciales.find((x) => x.id === v.comercialId);
            return `- ${legible(new Date(v.inicio), zona)} · ${v.ref} ${i?.titulo ?? ""} · ${l ? quien(l) : "?"}${l?.telefono ? ` (${l.telefono})` : ""} · ${com?.nombre ?? ""} · contacto_id ${v.leadId}`;
          })
          .join("\n");
      }
      case "buscar_contactos": {
        const p = ESQ.buscar_contactos.parse(entrada);
        const t = (p.texto ?? "").toLowerCase().trim();
        const lista = (await repo.leads(500))
          .filter((l) => !p.estado || l.estado === p.estado)
          .filter((l) => !t || [l.nombre, l.telefono, l.email, l.inmuebleRef].some((x) => x?.toLowerCase().includes(t)))
          .slice(0, 15);
        if (!lista.length) return "No hay contactos que coincidan.";
        return lista
          .map((l) => {
            const ultimo = l.mensajes.at(-1);
            return `- id ${l.id} · ${quien(l)} · ${l.canal}${l.inmuebleRef ? ` · ${l.inmuebleRef}` : ""} · ${l.estado}${l.temperatura ? ` · ${l.temperatura}` : ""}${ultimo ? ` · último: «${ultimo.texto.slice(0, 80)}» (${legible(new Date(ultimo.en), zona)})` : ""}`;
          })
          .join("\n");
      }
      case "ver_contacto": {
        const l = await leadOError(ESQ.id.parse(entrada).id);
        const visitas = (await repo.visitas()).filter((v) => v.leadId === l.id && v.estado === "agendada");
        const com = c.comerciales.find((x) => x.id === l.comercialId);
        return [
          `${quien(l)} · ${l.canal} · estado ${l.estado}${l.temperatura ? ` · ${l.temperatura}` : ""}`,
          `Teléfono: ${l.telefono ?? "–"} · Email: ${l.email ?? "–"}`,
          l.inmuebleRef ? `Piso: ${l.inmuebleRef}` : "",
          com ? `Comercial: ${com.nombre}` : "",
          Object.keys(l.cualificacion).length ? `Cualificación: ${Object.entries(l.cualificacion).map(([k, v]) => `${k}: ${v}`).join("; ")}` : "",
          l.notas ? `Notas: ${l.notas}` : "",
          visitas.length ? `Visitas: ${visitas.map((v) => `${legible(new Date(v.inicio), zona)} (${v.ref})`).join(", ")}` : "",
          "Últimos mensajes:",
          ...l.mensajes.slice(-10).map((m) => `[${legible(new Date(m.en), zona)}] ${({ lead: "Cliente", agente: "Asistente", comercial: "Agencia", sistema: "Sistema" } as const)[m.de]}: ${m.texto.slice(0, 400)}`),
        ]
          .filter(Boolean)
          .join("\n");
      }
      case "ver_inmueble": {
        const ref = ESQ.ref.parse(entrada).ref.toUpperCase();
        const i = c.inmuebles.find((x) => x.ref.toUpperCase() === ref);
        if (!i) return `No hay ningún piso con la referencia ${ref}.`;
        const leads = (await repo.leads(500)).filter((l) => l.inmuebleRef?.toUpperCase() === ref);
        return `${i.ref} · ${i.titulo} · ${i.operacion} · ${formatoPrecio(i)} · ${i.estado}${i.barrio ? ` · ${i.barrio}` : ""}\nContactos interesados: ${leads.length}${leads.length ? ` (${leads.slice(0, 8).map(quien).join(", ")})` : ""}`;
      }
      case "cambiar_estado_inmueble": {
        if (c.usuario.rol === "comercial") throw new Error("Solo un administrador puede cambiar el estado de un piso.");
        const p = ESQ.estado.parse(entrada);
        const i = c.inmuebles.find((x) => x.ref.toUpperCase() === p.ref.toUpperCase());
        if (!i) throw new Error(`No hay ningún piso con la referencia ${p.ref}.`);
        await repo.guardarInmueble({ ...i, estado: p.estado });
        i.estado = p.estado;
        return `Hecho: ${i.ref} ahora está ${p.estado}.`;
      }
      case "preparar_mensaje": {
        const p = ESQ.preparar.parse(entrada);
        const l = await leadOError(p.contacto_id);
        const b: Borrador = { id: randomUUID().slice(0, 8), leadId: l.id, texto: p.texto, turno: est.turno };
        est.borradores.push(b);
        return `Borrador ${b.id} para ${quien(l)} (${l.canal}). Enséñaselo y pregunta si lo envías:\n${p.texto}`;
      }
      case "enviar_borrador": {
        const b = est.borradores.find((x) => x.id === ESQ.borrador.parse(entrada).borrador_id);
        if (!b) throw new Error("No encuentro ese borrador. Prepáralo otra vez.");
        // La confirmación tiene que llegar en un mensaje posterior al que creó el borrador
        if (b.turno >= est.turno) throw new Error("Primero enséñale el borrador y espera a que confirme en su siguiente mensaje.");
        await c.enviarAlContacto(b.leadId, b.texto);
        est.borradores = est.borradores.filter((x) => x.id !== b.id);
        return "Enviado. El asistente de clientes queda en pausa con este contacto; lo lleva la agencia.";
      }
      case "tomar_conversacion": {
        const l = await leadOError(ESQ.contacto.parse(entrada).contacto_id);
        await c.tomarConversacion(l.id);
        return `Hecho: ${quien(l)} lo lleva ahora la agencia.`;
      }
      case "devolver_al_asistente": {
        const l = await leadOError(ESQ.contacto.parse(entrada).contacto_id);
        await c.devolverAlAsistente(l.id);
        return `Hecho: el asistente vuelve a atender a ${quien(l)}.`;
      }
      default:
        throw new Error(`Herramienta desconocida: ${nombre}`);
    }
  }
}
