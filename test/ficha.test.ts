import { test } from "node:test";
import assert from "node:assert/strict";
import { montar, CLAVE } from "./montaje.js";

async function preparar(tc: Parameters<typeof montar>[0]) {
  const t = await montar(tc);
  const [c1, c2] = await t.repo.comerciales();
  const lead = await t.repo.crearLead({ canal: "whatsapp", origen: "whatsapp", nombre: "Ana", telefono: "600111222", comercialId: c1.id });
  await t.usuarios.crear({ email: "marta@brisa.es", nombre: "Marta", contrasena: CLAVE, rol: "comercial", agenciaId: t.demo.id, comercialId: c1.id });
  const cookieMarta = (await t.entrar("marta@brisa.es"))!;
  return { t, c1, c2, lead, cookieMarta };
}

test("ficha editable: el equipo corrige datos, temperatura, etapa, comercial y cualificación", async (tc) => {
  const { t, c2, lead, cookieMarta } = await preparar(tc);
  const r = await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, {
    nombre: " Ana López ", email: "ana@x.es", temperatura: "caliente", estado: "cualificado", comercialId: c2.id, inmuebleRef: "BM-101",
    cualificacion: { presupuesto: "250.000 €", plazo: "3 meses" },
  }, cookieMarta);
  assert.equal(r.status, 200, r.texto);
  assert.equal(r.json.nombre, "Ana López");
  assert.equal(r.json.temperatura, "caliente");
  assert.equal(r.json.estado, "cualificado");
  assert.equal(r.json.comercialId, c2.id);
  assert.equal(r.json.inmuebleRef, "BM-101");
  assert.deepEqual(r.json.cualificacion, { presupuesto: "250.000 €", plazo: "3 meses" });

  // Vaciar un dato de cualificación lo quita; el resto se queda
  const r2 = await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, { cualificacion: { plazo: "" }, temperatura: null });
  assert.deepEqual(r2.json.cualificacion, { presupuesto: "250.000 €" });
  assert.equal(r2.json.temperatura, null);

  // No se cuela nada raro
  assert.equal((await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, { estado: "visita_agendada" })).status, 400, "la visita sale de agendar");
  assert.equal((await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, { estado: "humano" })).status, 400);
  assert.equal((await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, { seguimientosEnviados: 0 })).status, 400, "campos no editables");
  assert.equal((await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, { comercialId: "00000000-0000-4000-8000-000000000000" })).status, 400);
  assert.equal((await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, { inmuebleRef: "NO-EXISTE" })).status, 400);
  assert.equal((await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, { email: "no es un email" })).status, 400);
});

test("con una visita pendiente no se mueve de etapa a mano", async (tc) => {
  const { t, c1, lead } = await preparar(tc);
  await t.repo.crearVisita({ leadId: lead.id, ref: "BM-101", comercialId: c1.id, inicio: "2026-12-16T09:00:00Z", fin: "2026-12-16T09:45:00Z" });
  await t.repo.actualizarLead(lead.id, { estado: "visita_agendada" });
  const r = await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, { estado: "descartado" });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /visita pendiente/);
  assert.equal((await t.pedir("PATCH", `${t.A}/leads/${lead.id}`, { temperatura: "frio" })).status, 200, "lo demás sí");
});

test("notas del equipo: cada uno borra las suyas y el administrador cualquiera", async (tc) => {
  const { t, lead, cookieMarta } = await preparar(tc);
  assert.equal((await t.pedir("POST", `${t.A}/leads/${lead.id}/notas`, { texto: "  " }, cookieMarta)).status, 400);
  const n1 = (await t.pedir("POST", `${t.A}/leads/${lead.id}/notas`, { texto: "Prefiere que la llamen por la tarde" }, cookieMarta)).json;
  assert.equal(n1.autor, "Marta");
  const n2 = (await t.pedir("POST", `${t.A}/leads/${lead.id}/notas`, { texto: "Tiene la hipoteca aprobada" })).json;
  const lista = (await t.pedir("GET", `${t.A}/leads/${lead.id}/notas`, undefined, cookieMarta)).json;
  assert.deepEqual(lista.map((n: any) => n.id), [n2.id, n1.id], "la más reciente primero");

  const estado = (await t.pedir("GET", `${t.A}/estado`)).json;
  assert.equal(estado.leads.find((l: any) => l.id === lead.id).notasEquipo, 2);

  assert.equal((await t.pedir("DELETE", `${t.A}/leads/${lead.id}/notas/${n2.id}`, {}, cookieMarta)).status, 404, "la comercial no borra la del admin");
  assert.equal((await t.pedir("DELETE", `${t.A}/leads/${lead.id}/notas/${n1.id}`, {}, cookieMarta)).status, 200);
  assert.equal((await t.pedir("DELETE", `${t.A}/leads/${lead.id}/notas/${n2.id}`, {})).status, 200, "el admin sí");
  assert.equal((await t.pedir("POST", `${t.A}/leads/00000000-0000-4000-8000-000000000000/notas`, { texto: "x" })).status, 404);

  // Otra agencia no ve ni toca las notas
  const otra = await t.agencias.crear({ nombre: "Otra" });
  await t.usuarios.crear({ email: "o@otra.es", nombre: "O", contrasena: CLAVE, rol: "admin", agenciaId: otra.id });
  const cookieOtra = (await t.entrar("o@otra.es"))!;
  assert.equal((await t.pedir("GET", `${t.A}/leads/${lead.id}/notas`, undefined, cookieOtra)).status, 403);
  assert.deepEqual((await t.pedir("GET", `/api/agencias/${otra.id}/leads/${lead.id}/notas`, undefined, cookieOtra)).json, []);
});

test("visitas: cambiar la hora, marcar hecha o que no vino", async (tc) => {
  const { t, c1, lead, cookieMarta } = await preparar(tc);
  // Lunes 14/12 a las 10:00 en Madrid es «ahora» en los tests
  const v = await t.repo.crearVisita({ leadId: lead.id, ref: "BM-101", comercialId: c1.id, inicio: "2026-12-15T09:00:00Z", fin: "2026-12-15T09:45:00Z" });
  await t.repo.crearVisita({ leadId: lead.id, ref: "BM-102", comercialId: c1.id, inicio: "2026-12-16T09:00:00Z", fin: "2026-12-16T09:45:00Z" });
  await t.repo.marcarRecordatorio(v.id);

  assert.equal((await t.pedir("PUT", `${t.A}/visitas/${v.id}`, { inicio: "2026-12-13T09:00:00Z" }, cookieMarta)).status, 400, "en el pasado no");
  const choque = await t.pedir("PUT", `${t.A}/visitas/${v.id}`, { inicio: "2026-12-16T09:30:00Z" }, cookieMarta);
  assert.equal(choque.status, 409, "se solapa con otra visita del mismo comercial");

  const r = await t.pedir("PUT", `${t.A}/visitas/${v.id}`, { inicio: "2026-12-17T16:00:00Z" }, cookieMarta);
  assert.equal(r.status, 200, r.texto);
  assert.equal(new Date(r.json.inicio).toISOString(), "2026-12-17T16:00:00.000Z");
  assert.equal(new Date(r.json.fin).toISOString(), "2026-12-17T16:45:00.000Z", "misma duración");
  const [fila] = await t.db.query("select recordatorio_en from visitas where id = $1", [v.id]);
  assert.equal(fila.recordatorio_en, null, "se recordará la hora nueva");
  const l = await t.repo.lead(lead.id);
  assert.match(l!.mensajes.at(-1)!.texto, /cambiada al .* por Marta/);
  assert.ok((await t.repo.avisos()).some((a) => a.tipo === "visita" && /Visita cambiada/.test(a.texto)));

  // Aún no ha empezado: no se puede marcar
  assert.equal((await t.pedir("POST", `${t.A}/visitas/${v.id}/resultado`, { resultado: "hecha" })).status, 400);
  t.mover(4 * 86_400_000);
  assert.equal((await t.pedir("POST", `${t.A}/visitas/${v.id}/resultado`, { resultado: "quizá" })).status, 400);
  const nv = await t.pedir("POST", `${t.A}/visitas/${v.id}/resultado`, { resultado: "no_vino" }, cookieMarta);
  assert.equal(nv.status, 200, nv.texto);
  assert.equal(nv.json.resultado, "no_vino");
  const est = (await t.pedir("GET", `${t.A}/estado`)).json;
  assert.equal(est.visitas.find((x: any) => x.id === v.id).resultado, "no_vino");
  assert.equal((await t.pedir("POST", `${t.A}/visitas/${v.id}/resultado`, { resultado: null })).json.resultado, null);
});
