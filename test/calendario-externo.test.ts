import { test } from "node:test";
import assert from "node:assert/strict";
import { montar } from "./montaje.js";
import { franjasOcupadas, normalizarUrlCalendario } from "../src/calendarioExterno.js";

const URL_MARTA = "https://calendar.google.com/calendar/ical/marta%40gmail.com/private-abc123/basic.ics";

// Lunes 14/12/2026. Marta: martes de 10:00 a 13:00 en la notaría; un evento «disponible» que no bloquea;
// todos los miércoles a las 10:00 (excepto el 23), y el jueves 17 de vacaciones.
const ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Google Inc//Google Calendar 70.9054//EN
BEGIN:VEVENT
DTSTART;TZID=Europe/Madrid:20261215T100000
DTEND;TZID=Europe/Madrid:20261215T130000
UID:notaria@x
SUMMARY:Notaría (privado)
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Europe/Madrid:20261215T170000
DTEND;TZID=Europe/Madrid:20261215T190000
TRANSP:TRANSPARENT
UID:libre@x
END:VEVENT
BEGIN:VEVENT
DTSTART;TZID=Europe/Madrid:20261202T100000
DTEND;TZID=Europe/Madrid:20261202T110000
RRULE:FREQ=WEEKLY;BYDAY=WE
EXDATE;TZID=Europe/Madrid:20261223T100000
UID:reunion@x
END:VEVENT
BEGIN:VEVENT
DTSTART;VALUE=DATE:20261217
DTEND;VALUE=DATE:20261218
UID:vacaciones@x
END:VEVENT
END:VCALENDAR
`;

test("calendario externo: lee franjas ocupadas (sueltas, repetidas, de todo el día) y no los títulos", () => {
  const f = franjasOcupadas(ICS, new Date("2026-12-14T00:00:00Z"), new Date("2026-12-31T00:00:00Z"), "Europe/Madrid");
  assert.deepEqual(f, [
    { inicio: "2026-12-15T09:00:00.000Z", fin: "2026-12-15T12:00:00.000Z" },
    { inicio: "2026-12-16T09:00:00.000Z", fin: "2026-12-16T10:00:00.000Z" },
    { inicio: "2026-12-16T23:00:00.000Z", fin: "2026-12-17T23:00:00.000Z" },
    { inicio: "2026-12-30T09:00:00.000Z", fin: "2026-12-30T10:00:00.000Z" },
  ]);
  assert.equal(normalizarUrlCalendario("webcal://calendar.google.com/calendar/ical/x/private-y/basic.ics"), "https://calendar.google.com/calendar/ical/x/private-y/basic.ics");
  assert.throws(() => normalizarUrlCalendario("https://calendar.google.com/calendar/embed?src=x"), /secreta/);
  assert.throws(() => normalizarUrlCalendario("http://169.254.169.254/latest/meta-data"), /Solo se admiten/);
  assert.throws(() => normalizarUrlCalendario("https://evil.example/cal.ics"), /Solo se admiten/);
});

test("calendario externo: el asistente no ofrece ni agenda huecos en los que el comercial está ocupado", async (tc) => {
  let ics = ICS;
  let descargas = 0;
  let fallar = false;
  const descargarIcs = async (url: string) => {
    descargas++;
    if (fallar) throw new Error("El calendario ya no es accesible: puede que se haya cambiado la dirección secreta.");
    assert.equal(url, URL_MARTA);
    return ics;
  };
  const guion: Parameters<typeof montar>[1] = [];
  const t = await montar(tc, guion, { descargarIcs });
  const marta = (await t.repo.comerciales()).find((c) => c.nombre === "Marta Ruiz")!;

  // Una dirección que no es la secreta no se acepta
  const mala = await t.pedir("PUT", t.A + `/comerciales/${marta.id}/calendario-externo`, { url: "https://example.com/x.ics" });
  assert.equal(mala.status, 400);
  const r = await t.pedir("PUT", t.A + `/comerciales/${marta.id}/calendario-externo`, { url: URL_MARTA });
  assert.equal(r.status, 200);
  assert.ok(r.json.franjas >= 3);
  const estado = (await t.pedir("GET", t.A + "/estado")).json;
  const enPanel = estado.comerciales.find((c: any) => c.id === marta.id);
  assert.equal(enPanel.calendario.error, null);
  assert.equal(JSON.stringify(estado).includes("private-abc123"), false, "la dirección secreta no vuelve al panel");
  assert.equal(JSON.stringify(estado).includes("Notaría"), false);

  // ver_huecos_visita: martes de 10 a 13 y miércoles a las 10 no se ofrecen; el jueves entero tampoco
  guion.push(
    [{ herramienta: { nombre: "guardar_datos_lead", entrada: { nombre: "Laura", inmueble_ref: "BM-101", operacion: "compra" } } }, { herramienta: { nombre: "ver_huecos_visita", entrada: { ref: "BM-101", desde_fecha: "2026-12-15" } } }],
    [{ texto: "Te propongo..." }],
  );
  await t.post(t.A + "/sim/whatsapp", { telefono: "622222222", nombre: "Laura", texto: "Quiero ver el piso de Ruzafa" });
  await t.motor.esperar();
  const res = JSON.parse((t.modelo.peticiones[1].messages.at(-1)!.content as any[]).find((b) => b.type === "tool_result" && b.content.includes("huecos")).content);
  const inicios: string[] = res.huecos.map((h: any) => h.inicio);
  assert.ok(inicios.length > 0);
  const choca = (ini: string, desde: string, hasta: string) => ini >= desde && ini < hasta;
  assert.equal(inicios.some((i) => choca(i, "2026-12-15T09:00:00.000Z", "2026-12-15T12:00:00.000Z")), false, "notaría");
  assert.equal(inicios.some((i) => choca(i, "2026-12-16T09:00:00.000Z", "2026-12-16T10:00:00.000Z")), false, "reunión de los miércoles");
  assert.equal(inicios.some((i) => i.startsWith("2026-12-17")), false, "vacaciones");

  // Marta apunta algo justo en el hueco que el cliente elige: antes de agendar se vuelve a leer
  const elegido = inicios.find((i) => i.startsWith("2026-12-16T1"))!;
  ics = ICS.replace("END:VCALENDAR", `BEGIN:VEVENT\nDTSTART:${elegido.replace(/[-:]/g, "").replace(".000", "")}\nDTEND:${new Date(Date.parse(elegido) + 3 * 3600_000).toISOString().replace(/[-:]/g, "").replace(".000", "")}\nUID:nuevo@x\nEND:VEVENT\nEND:VCALENDAR`);
  t.mover(5 * 60_000);
  const antes = descargas;
  guion.push(
    [{ herramienta: { nombre: "guardar_datos_lead", entrada: { telefono: "622222222" } } }, { herramienta: { nombre: "agendar_visita", entrada: { ref: "BM-101", inicio: elegido } } }],
    [{ texto: "Ese hueco ya no está, te propongo otro." }],
  );
  await t.post(t.A + "/sim/whatsapp", { telefono: "622222222", texto: "El miércoles me va bien" });
  await t.motor.esperar();
  assert.equal(descargas, antes + 1, "se relee el calendario antes de agendar");
  assert.equal((await t.repo.visitas()).length, 0, "no se agenda encima de su nueva cita");
  assert.match(JSON.stringify(t.modelo.peticiones.at(-1)!.messages.at(-1)), /ya no está libre/);

  // Se relee cada 10 minutos en la vuelta de seguimientos; si falla, se ve el error y se conservan las franjas
  fallar = true;
  t.mover(11 * 60_000);
  await t.motor.seguimientosTodas();
  const com = (await t.repo.comerciales()).find((c) => c.id === marta.id)!;
  assert.match(com.calendario!.error!, /ya no es accesible/);
  assert.ok((await t.repo.ocupados()).some((o) => o.comercialId === marta.id && o.inicio === "2026-12-15T09:00:00.000Z"));

  // Desconectar: deja de contar
  assert.equal((await t.pedir("DELETE", t.A + `/comerciales/${marta.id}/calendario-externo`, {})).status, 200);
  assert.equal((await t.repo.ocupados()).length, 0);
  assert.equal((await t.repo.comerciales()).find((c) => c.id === marta.id)!.calendario, null);
});
