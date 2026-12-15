import { fechaLocal, sumarMeses } from "./tiempo.js";
import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import type { Agencia, Comercial, Inmueble, Lead } from "./tipos.js";
import type { Repo } from "./repo.js";
import { huecosLibres, huecoValido } from "./calendario.js";
import { legible } from "./tiempo.js";
import { formatoPrecio } from "./prompt.js";
import { asignacionDe, comercialPara } from "./reparto.js";

/** Todo lo que el agente necesita de UNA agencia para atender un turno. */
export interface Contexto {
  agencia: Agencia;
  comerciales: Comercial[];
  inmuebles: Inmueble[];
  repo: Repo;
  ahora: () => Date;
  alNotificar?: (evento: "visita" | "aviso" | "humano", datos: unknown) => void;
  /** Vuelve a leer el calendario externo del comercial si hace rato que no se lee (antes de agendar). */
  refrescarCalendario?: (comercialId: string) => Promise<void>;
  /** Envía fotos del inmueble por el canal del contacto. Devuelve qué ha pasado, para el modelo. */
  enviarFotos?: (lead: Lead, i: Inmueble, ids: string[]) => Promise<Record<string, unknown>>;
}

type Tool = Anthropic.Beta.Messages.BetaTool;

export const definiciones: Tool[] = [
  {
    name: "buscar_inmuebles",
    description:
      "Busca en la cartera de la agencia inmuebles que encajen con lo que pide el contacto. Úsala para proponer alternativas. Devuelve como mucho 5 resultados disponibles.",
    input_schema: {
      type: "object",
      properties: {
        operacion: { type: "string", enum: ["venta", "alquiler"] },
        precio_max: { type: "number", description: "Precio máximo en euros (total en venta, mensual en alquiler)" },
        habitaciones_min: { type: "integer" },
        zona: { type: "string", description: "Barrio o zona, texto libre" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ver_inmueble",
    description: "Devuelve la ficha completa de un inmueble por su referencia (por ejemplo BM-101).",
    input_schema: {
      type: "object",
      properties: { ref: { type: "string" } },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "enviar_fotos",
    description:
      "Envía al contacto las fotos de un inmueble por su canal (en WhatsApp y Telegram llegan como imágenes; en email te devuelve los enlaces para que los pongas en tu respuesta). Úsala cuando pida fotos o cuando ayuden a decidir la visita. Tras enviarlas, tu respuesta solo comenta las fotos en una frase: no repitas los enlaces salvo en email.",
    input_schema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        cuantas: { type: "integer", description: "Cuántas enviar (por defecto 4, como mucho 10)" },
      },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "guardar_datos_lead",
    description:
      "Guarda en la ficha del contacto los datos que vaya dando y su cualificación. Llama solo con los campos que conozcas; los demás se conservan.",
    input_schema: {
      type: "object",
      properties: {
        nombre: { type: "string" },
        telefono: { type: "string" },
        email: { type: "string" },
        inmueble_ref: { type: "string", description: "Referencia del inmueble principal de interés" },
        operacion: { type: "string", enum: ["compra", "alquiler"] },
        presupuesto: { type: "string", description: "Tal como lo diga el contacto, p. ej. «hasta 300.000 €»" },
        financiacion: { type: "string" },
        plazo: { type: "string" },
        preferencias: { type: "string", description: "Zonas, habitaciones, mascotas, garaje..." },
        temperatura: { type: "string", enum: ["caliente", "templado", "frio"] },
        notas: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ver_huecos_visita",
    description:
      "Devuelve los próximos huecos libres para visitar un inmueble, según la agenda de su comercial. Cada hueco trae «inicio» (ISO) y un texto legible.",
    input_schema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        desde_fecha: { type: "string", description: "Opcional, AAAA-MM-DD, si el contacto pide a partir de un día" },
      },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "agendar_visita",
    description:
      "Agenda la visita en el calendario del comercial. Solo cuando el contacto haya confirmado una de las horas ofrecidas y tengas su nombre y teléfono.",
    input_schema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        inicio: { type: "string", description: "El valor «inicio» exacto devuelto por ver_huecos_visita" },
      },
      required: ["ref", "inicio"],
      additionalProperties: false,
    },
  },
  {
    name: "cambiar_visita",
    description:
      "Cambia el día y la hora de la visita que el contacto ya tiene agendada (no crea otra). Antes consulta ver_huecos_visita y confirma con el contacto la hora nueva. Si tiene varias visitas, indica la referencia del piso.",
    input_schema: {
      type: "object",
      properties: {
        inicio: { type: "string", description: "El valor «inicio» exacto devuelto por ver_huecos_visita" },
        ref: { type: "string", description: "Referencia del piso de la visita, si tiene más de una" },
      },
      required: ["inicio"],
      additionalProperties: false,
    },
  },
  {
    name: "cancelar_visita",
    description: "Cancela la visita que el contacto tiene agendada, cuando te dice que no va a ir y no quiere otra hora. Avisa al comercial.",
    input_schema: {
      type: "object",
      properties: {
        motivo: { type: "string", description: "Por qué la cancela, con sus palabras" },
        ref: { type: "string", description: "Referencia del piso de la visita, si tiene más de una" },
      },
      required: ["motivo"],
      additionalProperties: false,
    },
  },
  {
    name: "avisar_comercial",
    description: "Envía al comercial responsable un resumen del contacto para que haga el seguimiento.",
    input_schema: {
      type: "object",
      properties: {
        resumen: { type: "string", description: "3 a 5 líneas: quién es, qué busca, cualificación, temperatura y siguiente paso" },
        urgencia: { type: "string", enum: ["normal", "alta"] },
      },
      required: ["resumen", "urgencia"],
      additionalProperties: false,
    },
  },
  {
    name: "registrar_queja",
    description:
      "Registra una queja o reclamación del contacto (por el trato recibido, una visita, un comercial, el estado del inmueble…) y la pasa a la responsable de la agencia, no al comercial. Detiene las respuestas automáticas para este contacto. Úsala en vez de pasar_a_humano cuando haya queja.",
    input_schema: {
      type: "object",
      properties: {
        categoria: { type: "string", enum: ["trato", "visita", "inmueble", "otro"] },
        resumen: { type: "string", description: "Qué ha pasado, en 2 o 3 frases y con las palabras del contacto" },
        sobre_su_comercial: { type: "boolean", description: "true si la queja es sobre el comercial que le atiende" },
      },
      required: ["categoria", "resumen"],
      additionalProperties: false,
    },
  },
  {
    name: "solicitud_privacidad",
    description:
      "Registra que el contacto quiere ejercer sus derechos de protección de datos: ver qué datos tenéis (acceso), corregirlos (rectificacion), borrarlos (supresion), que no se usen para escribirle (oposicion), limitar su uso (limitacion) o llevárselos (portabilidad). La agencia tiene un mes para responder. Detiene las respuestas automáticas.",
    input_schema: {
      type: "object",
      properties: {
        derecho: { type: "string", enum: ["acceso", "rectificacion", "supresion", "oposicion", "limitacion", "portabilidad"] },
        detalle: { type: "string", description: "Lo que pide, con sus palabras" },
      },
      required: ["derecho", "detalle"],
      additionalProperties: false,
    },
  },
  {
    name: "pasar_a_humano",
    description:
      "Pasa la conversación a una persona de la agencia y detiene las respuestas automáticas para este contacto.",
    input_schema: {
      type: "object",
      properties: {
        motivo: { type: "string" },
        resumen: { type: "string", description: "Contexto para la persona que lo coge" },
        es_propietario: { type: "boolean", description: "true si es alguien que quiere vender o alquilar su vivienda con la agencia" },
      },
      required: ["motivo", "resumen"],
      additionalProperties: false,
    },
  },
];

const esquemas = {
  buscar_inmuebles: z.object({
    operacion: z.enum(["venta", "alquiler"]).optional(),
    precio_max: z.number().optional(),
    habitaciones_min: z.number().int().optional(),
    zona: z.string().optional(),
  }),
  ver_inmueble: z.object({ ref: z.string() }),
  enviar_fotos: z.object({ ref: z.string(), cuantas: z.number().int().min(1).max(10).optional() }),
  guardar_datos_lead: z.object({
    nombre: z.string().optional(),
    telefono: z.string().optional(),
    email: z.string().optional(),
    inmueble_ref: z.string().optional(),
    operacion: z.enum(["compra", "alquiler"]).optional(),
    presupuesto: z.string().optional(),
    financiacion: z.string().optional(),
    plazo: z.string().optional(),
    preferencias: z.string().optional(),
    temperatura: z.enum(["caliente", "templado", "frio"]).optional(),
    notas: z.string().optional(),
  }),
  ver_huecos_visita: z.object({ ref: z.string(), desde_fecha: z.string().optional() }),
  agendar_visita: z.object({ ref: z.string(), inicio: z.string() }),
  cambiar_visita: z.object({ inicio: z.string(), ref: z.string().optional() }),
  cancelar_visita: z.object({ motivo: z.string(), ref: z.string().optional() }),
  avisar_comercial: z.object({ resumen: z.string(), urgencia: z.enum(["normal", "alta"]) }),
  registrar_queja: z.object({ categoria: z.enum(["trato", "visita", "inmueble", "otro"]), resumen: z.string(), sobre_su_comercial: z.boolean().optional() }),
  solicitud_privacidad: z.object({ derecho: z.enum(["acceso", "rectificacion", "supresion", "oposicion", "limitacion", "portabilidad"]), detalle: z.string() }),
  pasar_a_humano: z.object({ motivo: z.string(), resumen: z.string(), es_propietario: z.boolean().optional() }),
};

export type NombreHerramienta = keyof typeof esquemas;

function quitarAcentos(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function buscarRef(ctx: Contexto, ref: string) {
  return ctx.inmuebles.find((i) => i.ref.toLowerCase() === ref.trim().toLowerCase());
}

/** Comercial que atiende a este contacto (para este piso), según el reparto de la agencia. */
function comercialDe(ctx: Contexto, lead: Lead, i?: Inmueble): Promise<Comercial> {
  return comercialPara(ctx, lead, i);
}

/** Si el contacto aún no tiene comercial (o la agencia asigna por piso), lo deja asignado. */
function asignar(ctx: Contexto, lead: Lead, c: Comercial): Partial<Lead> {
  if (!lead.comercialId || asignacionDe(ctx.agencia).cliente === "piso") return { comercialId: c.id };
  return {};
}

/** La visita pendiente del contacto (la del piso indicado si tiene varias). Lanza un error que el modelo entiende. */
async function suVisita(ctx: Contexto, lead: Lead, ref?: string) {
  const ahora = ctx.ahora().getTime();
  const suyas = (await ctx.repo.visitas()).filter((v) => v.leadId === lead.id && Date.parse(v.fin) > ahora);
  const elegidas = ref ? suyas.filter((v) => v.ref.toLowerCase() === ref.trim().toLowerCase()) : suyas;
  if (!elegidas.length) throw new Error(ref ? `El contacto no tiene ninguna visita pendiente a ${ref}.` : "El contacto no tiene ninguna visita pendiente. Si quiere visitar, usa ver_huecos_visita y agendar_visita.");
  if (elegidas.length > 1) throw new Error(`Tiene varias visitas pendientes (${elegidas.map((v) => v.ref).join(", ")}). Pregúntale cuál y repite con su referencia.`);
  return elegidas[0];
}

/** Ejecuta una herramienta y devuelve el texto (JSON) para el tool_result. Lanza Error si falla. */
export async function ejecutar(ctx: Contexto, lead: Lead, nombre: string, entrada: unknown): Promise<string> {
  if (!(nombre in esquemas)) throw new Error(`Herramienta desconocida: ${nombre}`);
  const n = nombre as NombreHerramienta;
  const parsed = esquemas[n].safeParse(entrada);
  if (!parsed.success) throw new Error(`Entrada no válida: ${parsed.error.message}`);
  const e = parsed.data as any;
  const zona = ctx.agencia.config.horarioVisitas.zonaHoraria;

  switch (n) {
    case "buscar_inmuebles": {
      const z = e.zona ? quitarAcentos(e.zona) : null;
      const res = ctx.inmuebles
        .filter((i) => i.estado === "disponible")
        .filter((i) => !e.operacion || i.operacion === e.operacion)
        .filter((i) => !e.precio_max || i.precio <= e.precio_max * 1.05)
        .filter((i) => !e.habitaciones_min || i.habitaciones >= e.habitaciones_min)
        .filter((i) => !z || quitarAcentos(i.barrio).includes(z))
        .slice(0, 5)
        .map((i) => ({ ref: i.ref, titulo: i.titulo, precio: formatoPrecio(i), barrio: i.barrio, m2: i.m2, habitaciones: i.habitaciones }));
      return JSON.stringify(res.length ? res : { resultado: "Ningún inmueble disponible encaja con esos filtros." });
    }
    case "ver_inmueble": {
      const i = buscarRef(ctx, e.ref);
      if (!i) throw new Error(`No existe el inmueble ${e.ref}`);
      const c = await comercialDe(ctx, lead, i).catch(() => null);
      const { comercial: _captador, fotos, url, ...ficha } = i;
      return JSON.stringify({
        ...ficha,
        precio_texto: formatoPrecio(i),
        comercial: c?.nombre ?? "un comercial de la agencia",
        fotos: fotos?.length ? `${fotos.length} fotos: envíalas con enviar_fotos si las pide` : "sin fotos cargadas",
        ...(url ? { anuncio: url } : {}),
      });
    }
    case "enviar_fotos": {
      const i = buscarRef(ctx, e.ref);
      if (!i) throw new Error(`No existe el inmueble ${e.ref}`);
      if (!i.fotos?.length) {
        return JSON.stringify({ resultado: i.url ? `Este inmueble no tiene fotos cargadas, pero puedes pasarle el anuncio: ${i.url}` : "Este inmueble no tiene fotos cargadas. Dile que se las enseña el comercial o que las verá en la visita." });
      }
      if (!ctx.enviarFotos) throw new Error("No se pueden enviar fotos desde aquí");
      return JSON.stringify(await ctx.enviarFotos(lead, i, i.fotos.slice(0, e.cuantas ?? 4)));
    }
    case "guardar_datos_lead": {
      const { nombre, telefono, email, inmueble_ref, temperatura, notas, ...cual } = e;
      const cambios: Partial<Lead> = {
        cualificacion: { ...lead.cualificacion, ...Object.fromEntries(Object.entries(cual).filter(([, v]) => v)) } as Record<string, string>,
      };
      if (nombre) cambios.nombre = nombre;
      if (telefono) cambios.telefono = telefono;
      if (email) cambios.email = email;
      if (inmueble_ref) {
        const i = buscarRef(ctx, inmueble_ref);
        if (i) {
          cambios.inmuebleRef = i.ref;
          // El primer piso por el que pregunta fija su comercial (si aún no tiene)
          if (!lead.comercialId) cambios.comercialId = (await comercialDe(ctx, lead, i).catch(() => null))?.id ?? undefined;
        }
      }
      if (temperatura) cambios.temperatura = temperatura;
      if (notas) cambios.notas = notas;
      const tieneCual = ["operacion", "presupuesto", "plazo"].every((k) => (cambios.cualificacion ?? {})[k]);
      if (lead.estado === "nuevo" || lead.estado === "conversando") cambios.estado = tieneCual ? "cualificado" : "conversando";
      await ctx.repo.actualizarLead(lead.id, cambios);
      return JSON.stringify({ ok: true });
    }
    case "ver_huecos_visita": {
      const i = buscarRef(ctx, e.ref);
      if (!i) throw new Error(`No existe el inmueble ${e.ref}`);
      if (i.estado !== "disponible") return JSON.stringify({ resultado: `El inmueble está ${i.estado}; no se puede visitar.` });
      const c = await comercialDe(ctx, lead, i);
      const huecos = huecosLibres(ctx.agencia.config, c.id, await ctx.repo.ocupados(), ctx.ahora(), { desdeFecha: e.desde_fecha });
      return JSON.stringify({ comercial: c.nombre, huecos: huecos.map((h) => ({ inicio: h.inicio, texto: h.texto })) });
    }
    case "agendar_visita": {
      const i = buscarRef(ctx, e.ref);
      if (!i) throw new Error(`No existe el inmueble ${e.ref}`);
      if (!lead.nombre || !lead.telefono) {
        throw new Error("Faltan el nombre y el teléfono del contacto. Pídelos y guárdalos antes de agendar.");
      }
      // Una visita por piso: si ya la tiene, se cambia, no se duplica
      const yaTiene = (await ctx.repo.visitas()).find((v) => v.leadId === lead.id && v.ref === i.ref && Date.parse(v.fin) > ctx.ahora().getTime());
      if (yaTiene) {
        throw new Error(`El contacto ya tiene una visita a ${i.ref} el ${legible(new Date(yaTiene.inicio), zona)}. Si quiere otra hora, usa cambiar_visita; si no va a ir, cancelar_visita.`);
      }
      const c = await comercialDe(ctx, lead, i);
      await ctx.refrescarCalendario?.(c.id).catch(() => {});
      const hueco = huecoValido(ctx.agencia.config, c.id, await ctx.repo.ocupados(), ctx.ahora(), e.inicio);
      if (!hueco) throw new Error("Ese hueco ya no está libre o no es válido. Vuelve a consultar ver_huecos_visita.");
      const visita = await ctx.repo.crearVisita({ leadId: lead.id, ref: i.ref, comercialId: c.id, inicio: hueco.inicio, fin: hueco.fin });
      const actualizado = await ctx.repo.actualizarLead(lead.id, { estado: "visita_agendada", inmuebleRef: i.ref, ...asignar(ctx, lead, c) });
      await ctx.repo.crearAviso({
        comercialId: c.id,
        leadId: lead.id,
        tipo: "visita",
        urgencia: "normal",
        texto: `Visita agendada: ${lead.nombre} (${lead.telefono}) · ${i.ref} ${i.titulo} · ${legible(new Date(hueco.inicio), zona)}`,
      });
      ctx.alNotificar?.("visita", { visita, lead: actualizado, inmueble: i });
      return JSON.stringify({
        ok: true,
        confirmacion: `${legible(new Date(hueco.inicio), zona)} con ${c.nombre}`,
        direccion_para_el_cliente: i.direccion,
      });
    }
    case "cambiar_visita": {
      const v = await suVisita(ctx, lead, e.ref);
      await ctx.refrescarCalendario?.(v.comercialId).catch(() => {});
      // Su propia visita no cuenta como ocupada
      const ocupados = (await ctx.repo.ocupados()).filter((o) => !(o.comercialId === v.comercialId && o.inicio === v.inicio && o.fin === v.fin));
      const hueco = huecoValido(ctx.agencia.config, v.comercialId, ocupados, ctx.ahora(), e.inicio);
      if (!hueco) throw new Error("Esa hora ya no está libre o no es válida. Vuelve a consultar ver_huecos_visita.");
      const r = await ctx.repo.reprogramarVisita(v.id, new Date(hueco.inicio));
      if (!r) throw new Error("La visita ya no está agendada.");
      if ("error" in r) throw new Error(`${r.error}. Vuelve a consultar ver_huecos_visita.`);
      const c = ctx.comerciales.find((x) => x.id === v.comercialId);
      const i = buscarRef(ctx, v.ref);
      await ctx.repo.crearAviso({
        comercialId: v.comercialId,
        leadId: lead.id,
        tipo: "visita",
        urgencia: "normal",
        texto: `Visita cambiada por el cliente: ${lead.nombre ?? "contacto"} · ${v.ref} · ahora el ${legible(new Date(r.ahora.inicio), zona)} (antes el ${legible(new Date(v.inicio), zona)})`,
      });
      ctx.alNotificar?.("visita", { visita: r.ahora, cambio: true, antes: v.inicio, lead, inmueble: i });
      return JSON.stringify({ ok: true, confirmacion: `${legible(new Date(r.ahora.inicio), zona)}${c ? ` con ${c.nombre}` : ""}`, direccion_para_el_cliente: i?.direccion });
    }
    case "cancelar_visita": {
      const v = await suVisita(ctx, lead, e.ref);
      await ctx.repo.cancelarVisita(v.id);
      await ctx.repo.crearAviso({
        comercialId: v.comercialId,
        leadId: lead.id,
        tipo: "visita",
        urgencia: "normal",
        texto: `Visita cancelada por el cliente: ${lead.nombre ?? "contacto"} · ${v.ref} · era el ${legible(new Date(v.inicio), zona)}. Motivo: ${e.motivo}`,
      });
      ctx.alNotificar?.("visita", { visita: { ...v, estado: "cancelada" }, cancelada: true, motivo: e.motivo, lead });
      return JSON.stringify({ ok: true, resultado: "Visita cancelada y comercial avisado. Ofrécele otra fecha u otro piso si encaja, sin insistir." });
    }
    case "avisar_comercial": {
      const inm = lead.inmuebleRef ? buscarRef(ctx, lead.inmuebleRef) : undefined;
      const c = await comercialDe(ctx, lead, inm).catch(() => null);
      const comercialId = c?.id ?? null;
      if (c && !lead.comercialId) await ctx.repo.actualizarLead(lead.id, { comercialId: c.id });
      const aviso = await ctx.repo.crearAviso({ comercialId, leadId: lead.id, tipo: "resumen", urgencia: e.urgencia, texto: e.resumen });
      ctx.alNotificar?.("aviso", { aviso, lead });
      return JSON.stringify({ ok: true });
    }
    case "registrar_queja": {
      const sobre = e.sobre_su_comercial ? lead.comercialId ?? null : null;
      await ctx.repo.crearSolicitud({
        leadId: lead.id,
        cliente: lead.nombre || lead.telefono || lead.email || null,
        tipo: "queja",
        categoria: e.categoria,
        texto: e.resumen,
        sobreComercialId: sobre,
        plazo: null,
      });
      const actualizado = await ctx.repo.actualizarLead(lead.id, { estado: "humano" });
      const nombreCom = sobre ? ctx.comerciales.find((c) => c.id === sobre)?.nombre : undefined;
      // comercialId null: el aviso va a la administración de la agencia, no al comercial
      const aviso = await ctx.repo.crearAviso({
        comercialId: null,
        leadId: lead.id,
        tipo: "queja",
        urgencia: "alta",
        texto: `Queja (${e.categoria})${nombreCom ? ` sobre ${nombreCom}` : ""}: ${e.resumen}`,
      });
      ctx.alNotificar?.("humano", { aviso, lead: actualizado });
      return JSON.stringify({
        ok: true,
        nota: "Registrada y enviada a la responsable de la agencia. Discúlpate por la experiencia sin culpar a nadie ni prometer nada concreto, dile que la responsable le contactará personalmente y no sigas la conversación.",
      });
    }
    case "solicitud_privacidad": {
      const zona = ctx.agencia.config.horarioVisitas.zonaHoraria;
      const plazo = sumarMeses(fechaLocal(ctx.ahora(), zona), 1);
      await ctx.repo.crearSolicitud({
        leadId: lead.id,
        cliente: lead.nombre || lead.telefono || lead.email || null,
        tipo: "privacidad",
        categoria: e.derecho,
        texto: e.detalle,
        sobreComercialId: null,
        plazo,
      });
      const actualizado = await ctx.repo.actualizarLead(lead.id, { estado: "humano" });
      const aviso = await ctx.repo.crearAviso({
        comercialId: null,
        leadId: lead.id,
        tipo: "privacidad",
        urgencia: "alta",
        texto: `Petición de privacidad (${e.derecho}): ${e.detalle}. Hay que responder antes del ${plazo.split("-").reverse().join("/")}.`,
      });
      ctx.alNotificar?.("humano", { aviso, lead: actualizado });
      return JSON.stringify({
        ok: true,
        nota: "Registrada. Dile que la agencia ha recibido su petición y le responderá en un plazo máximo de un mes, y que no le escribiréis más por este canal mientras tanto. No sigas la conversación.",
      });
    }
    case "pasar_a_humano": {
      const actualizado = await ctx.repo.actualizarLead(lead.id, { estado: "humano" });
      const aviso = await ctx.repo.crearAviso({
        comercialId: lead.comercialId,
        leadId: lead.id,
        tipo: e.es_propietario ? "captacion" : "humano",
        urgencia: "alta",
        texto: `${e.motivo}. ${e.resumen}`,
      });
      ctx.alNotificar?.("humano", { aviso, lead: actualizado });
      return JSON.stringify({ ok: true, nota: "Las respuestas automáticas quedan paradas para este contacto." });
    }
  }
}
