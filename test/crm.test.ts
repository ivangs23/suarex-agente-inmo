import { test } from "node:test";
import assert from "node:assert/strict";
import { fichaCrm } from "../src/crm.js";
import type { Lead, Visita } from "../src/tipos.js";

const AHORA = new Date("2026-12-15T10:00:00Z");
const PREGUNTAS = [
  { id: "operacion", pregunta: "¿Compra o alquiler?" },
  { id: "presupuesto", pregunta: "¿Presupuesto?" },
];

function lead(p: Partial<Lead> = {}): Lead {
  return {
    id: "l1",
    canal: "whatsapp",
    origen: "whatsapp",
    estado: "conversando",
    cualificacion: {},
    creadoEn: "2026-12-15T09:00:00Z",
    seguimientosEnviados: 0,
    mensajes: [],
    ...p,
  };
}
const visita = (inicio: string, p: Partial<Visita> = {}): Visita => ({
  id: "v1", leadId: "l1", ref: "BM-101", comercialId: "c1", inicio, fin: new Date(Date.parse(inicio) + 3_600_000).toISOString(), estado: "agendada", ...p,
} as Visita);

test("un contacto caliente y cualificado del todo sale listo para visitar", () => {
  const f = fichaCrm(lead({ estado: "cualificado", temperatura: "caliente", cualificacion: { operacion: "compra", presupuesto: "250.000" } }), [], PREGUNTAS, AHORA);
  assert.equal(f.puntos, 95);
  assert.equal(f.nivel, "listo");
  assert.equal(f.etapa, "cualificado");
  assert.match(f.siguientePaso, /proponle una visita/);
});

test("con visita agendada la prioridad es alta y el siguiente paso es la visita", () => {
  const f = fichaCrm(lead({ estado: "visita_agendada" }), [visita("2026-12-16T10:00:00Z")], PREGUNTAS, AHORA);
  assert.ok(f.puntos >= 85);
  assert.equal(f.etapa, "visita");
  assert.equal(f.proximaVisita, "2026-12-16T10:00:00Z");
  assert.match(f.siguientePaso, /^Visita el/);
});

test("una visita cancelada no cuenta", () => {
  const f = fichaCrm(lead(), [visita("2026-12-16T10:00:00Z", { estado: "cancelada" })], PREGUNTAS, AHORA);
  assert.equal(f.proximaVisita, null);
  assert.ok(f.puntos < 55);
});

test("si lo lleva una persona y el cliente espera, dice cuánto lleva esperando", () => {
  const f = fichaCrm(
    lead({ estado: "humano", mensajes: [{ id: "m1", de: "lead", canal: "whatsapp", texto: "¿Hola?", en: "2026-12-15T08:20:00Z" }] }),
    [], PREGUNTAS, AHORA,
  );
  assert.equal(f.etapa, "persona");
  assert.equal(f.esperandoDesde, "2026-12-15T08:20:00Z");
  assert.match(f.siguientePaso, /lleva 2 h esperando/);
});

test("cuenta los datos que faltan de la ficha", () => {
  const f = fichaCrm(lead({ nombre: "Ana", telefono: "600", cualificacion: { operacion: "compra" } }), [], PREGUNTAS, AHORA);
  assert.deepEqual(f.datos, { tiene: 3, total: 5, faltan: ["piso de interés", "presupuesto"] });
});

test("un contacto parado más de dos semanas se enfría", () => {
  const viejo = lead({ temperatura: "templado", creadoEn: "2026-11-20T10:00:00Z" });
  assert.equal(fichaCrm(viejo, [], PREGUNTAS, AHORA).nivel, "frio");
});

test("un contacto recién llegado no es frío: está por conocer", () => {
  const f = fichaCrm(lead({ estado: "nuevo", creadoEn: "2026-12-15T09:58:00Z" }), [], PREGUNTAS, AHORA);
  assert.equal(f.nivel, "porConocer");
});

test("dado de baja: 0 puntos", () => {
  const f = fichaCrm(lead({ estado: "descartado", temperatura: "caliente" }), [], PREGUNTAS, AHORA);
  assert.equal(f.puntos, 0);
  assert.equal(f.nivel, "descartado");
});
