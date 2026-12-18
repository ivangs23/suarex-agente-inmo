import { z } from "zod";
import { ESTADOS_INMUEBLE } from "./tipos.js";

const tramo = z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/, "Formato HH:MM-HH:MM");

export const esquemaConfig = z.object({
  ciudad: z.string().max(80),
  telefono: z.string().max(40),
  web: z.string().max(200),
  politicaPrivacidadUrl: z.string().max(300),
  asistente: z.object({ nombre: z.string().min(1).max(40), tono: z.string().max(500), idioma: z.string().max(200) }),
  horarioVisitas: z.object({
    zonaHoraria: z.string().min(1),
    duracionMinutos: z.number().int().min(15).max(240),
    dias: z.object({
      lunes: z.array(tramo), martes: z.array(tramo), miercoles: z.array(tramo), jueves: z.array(tramo),
      viernes: z.array(tramo), sabado: z.array(tramo), domingo: z.array(tramo),
    }),
    antelacionMinimaHoras: z.number().min(0).max(168),
    diasVista: z.number().int().min(1).max(60),
  }),
  cualificacion: z.array(z.object({ id: z.string().regex(/^[a-z_]+$/), pregunta: z.string().min(1).max(400) })).max(10),
  seguimientos: z.object({ minutosTrasSilencio: z.array(z.number().int().min(10)).max(6), plantillaFueraDeVentana: z.string() }),
  whatsapp: z.object({
    primerContactoTrasLeadDePortal: z.boolean(),
    plantillaPrimerContacto: z.string(),
    plantillas: z.record(z.string(), z.string().max(1024)),
  }),
  pasarAHumanoSi: z.array(z.string().max(300)).max(15),
  recordatorios: z.object({ horasAntes: z.number().min(0).max(72), plantilla: z.string() }).optional(),
  trasVisita: z.object({ horasDespues: z.number().min(0).max(72) }).optional(),
  legal: z
    .object({ titular: z.string().max(200), nif: z.string().max(20), direccion: z.string().max(300), email: z.string().email().or(z.literal("")) })
    .optional(),
  conservacionMeses: z.number().int().min(1).max(60).optional(),
  asignacion: z.object({ cliente: z.enum(["primero", "piso"]), reparto: z.enum(["turnos", "zona"]) }).optional(),
  resumen: z
    .object({
      activo: z.boolean(),
      hora: z.number().int().min(0).max(23),
      para: z
        .string()
        .max(500)
        .refine((s) => s.split(",").map((x) => x.trim()).filter(Boolean).every((x) => z.string().email().safeParse(x).success), "Algún email del resumen no es válido"),
    })
    .optional(),
  crmWebhookUrl: z.string().url().startsWith("https://").optional().or(z.literal("")),
  respuestasRapidas: z.array(z.object({ titulo: z.string().min(1).max(60), texto: z.string().min(1).max(2000) })).max(30).optional(),
});

/** Un campo de formulario vacío cuenta como no puesto. */
const opcional = <T extends z.ZodTypeAny>(esquema: T) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : typeof v === "string" ? v.trim() : v), esquema.optional());

/** Contacto apuntado a mano (llamada, visita a la oficina...). */
export const esquemaNuevoLead = z
  .object({
    nombre: z.string().trim().min(1, "Pon el nombre").max(120),
    telefono: opcional(z.string().max(40).refine((t) => t.replace(/\D/g, "").length >= 6, "El teléfono no parece válido")),
    email: opcional(z.string().email("El email no es válido").max(200)),
    inmuebleRef: opcional(z.string().max(30)),
    comercialId: opcional(z.string().max(60)),
    nota: opcional(z.string().max(2000)),
    plantilla: opcional(z.string().max(100)),
  })
  .refine((d) => d.telefono || d.email, "Pon al menos un teléfono o un email");

const textoFicha = (max: number) => z.string().trim().max(max).optional().transform((s) => s || undefined);
export const esquemaFicha = z
  .object({
    conservacion: textoFicha(60),
    situacion: textoFicha(60),
    antiguedad: textoFicha(40),
    orientacion: textoFicha(40),
    vistas: textoFicha(80),
    m2Construidos: z.number().nonnegative().max(1_000_000).optional(),
    parcela: z.number().nonnegative().max(100_000_000).optional(),
    calidades: z.record(z.string().trim().min(1).max(40), z.string().trim().min(1).max(150)).optional(),
    cerca: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  })
  .strict()
  // Lo vacío no se guarda: así una ficha sin datos no ocupa ni confunde al asistente
  .transform((f) => {
    const limpia = Object.fromEntries(
      Object.entries(f).filter(([, v]) => v !== undefined && v !== 0 && !(Array.isArray(v) && !v.length) && !(typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length)),
    );
    return limpia as typeof f;
  });

export const esquemaPrivado = z
  .object({
    propietario: textoFicha(120),
    telefono: textoFicha(40),
    email: textoFicha(200),
    captacion: textoFicha(60),
    alta: textoFicha(20),
    llaves: textoFicha(150),
    notas: textoFicha(1000),
  })
  .strict()
  .transform((p) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as typeof p);

export const esquemaInmueble = z.object({
  ref: z.string().min(1).max(30).regex(/^[A-Za-z0-9._-]+$/),
  titulo: z.string().min(1).max(200),
  operacion: z.enum(["venta", "alquiler"]),
  precio: z.number().positive(),
  barrio: z.string().max(100),
  direccion: z.string().max(200),
  m2: z.number().nonnegative(),
  habitaciones: z.number().int().nonnegative(),
  banos: z.number().int().nonnegative(),
  planta: z.string().max(100),
  extras: z.array(z.string().max(100)).max(30),
  comunidad: z.number().nonnegative().optional(),
  ibi: z.number().nonnegative().optional(),
  condiciones: z.string().max(500).optional(),
  descripcion: z.string().max(4000).optional(),
  ficha: esquemaFicha.optional(),
  privado: esquemaPrivado.optional(),
  estado: z.enum(ESTADOS_INMUEBLE),
  comercial: z.string(),
  url: z.string().max(500).url().startsWith("http").optional().or(z.literal("").transform(() => undefined)),
});

export const esquemaComercial = z.object({
  nombre: z.string().min(1).max(80),
  email: z.string().max(120),
  telefono: z.string().max(40),
  zonas: z.array(z.string().max(60)).max(30),
  activo: z.boolean(),
});

/**
 * Lo que una persona del equipo puede corregir a mano en la ficha de un contacto.
 * La etapa «visita agendada» no se pone a mano (sale de agendar una visita) y «lo lleva una
 * persona» tiene sus propios botones (tomar y devolver la conversación).
 */
const textoOpcional = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable();
export const esquemaEdicionLead = z
  .object({
    nombre: textoOpcional(120),
    telefono: textoOpcional(40),
    email: z.union([z.literal(""), z.email().max(200)]).transform((s) => s || null).nullable(),
    temperatura: z.enum(["caliente", "templado", "frio"]).nullable(),
    estado: z.enum(["nuevo", "conversando", "cualificado", "descartado"]),
    comercialId: z.uuid().nullable(),
    inmuebleRef: textoOpcional(60),
    cualificacion: z.record(z.string().regex(/^[a-z_]{1,40}$/), z.string().trim().max(300)),
  })
  .partial()
  .strict();

/** Búsquedas guardadas de un contacto (se mandan todas juntas: la lista completa sustituye a la anterior). */
export const esquemaBusquedas = z
  .array(
    z.object({
      id: z.string().max(60).optional(),
      operacion: z.enum(["venta", "alquiler"]),
      tipo: z.string().trim().max(40).optional().transform((s) => s || undefined),
      precioMax: z.number().positive().max(100_000_000).optional(),
      habitacionesMin: z.number().int().min(0).max(20).optional(),
      zonas: z.array(z.string().trim().min(1).max(80)).max(10).default([]),
      notas: z.string().trim().max(300).optional().transform((s) => s || undefined),
      creada: z.string().max(40).optional(),
    }),
  )
  .max(10);

/** Plan, plazo y fecha de pago de una agencia (solo SuarEx, desde /admin). */
export const esquemaPlanAgencia = z.object({
  plan: z.enum(["esencial", "asistente", "agencia"], { error: "Plan no válido" }).optional(),
  plazo: z.enum(["mensual", "anual", "bianual"], { error: "Plazo no válido" }).optional(),
  planHasta: z
    .preprocess((v) => (v === "" ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha no válida (AAAA-MM-DD)").nullable())
    .optional(),
});
