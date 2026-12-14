import { test } from "node:test";
import assert from "node:assert/strict";
import { configPorDefecto } from "../src/agencias.js";
import { huecosLibres, huecoValido } from "../src/calendario.js";
import { localAUtc } from "../src/tiempo.js";
import { LUNES_10H } from "./ayudas.js";

const agencia = configPorDefecto("Prueba");

test("localAUtc respeta horario de invierno y de verano en Madrid", () => {
  assert.equal(localAUtc("2026-12-15", "10:00", "Europe/Madrid").toISOString(), "2026-12-15T09:00:00.000Z");
  assert.equal(localAUtc("2026-07-15", "10:00", "Europe/Madrid").toISOString(), "2026-07-15T08:00:00.000Z");
});

test("los huecos respetan la antelación mínima, el horario y reparten días", () => {
  const huecos = huecosLibres(agencia, "marta", [], LUNES_10H);
  assert.equal(huecos.length, 6);
  // Antelación mínima de 3 h: nada antes de las 13:00 del lunes
  assert.ok(huecos.every((h) => Date.parse(h.inicio) >= Date.parse("2026-12-14T12:00:00Z")));
  const dias = new Set(huecos.map((h) => h.inicio.slice(0, 10)));
  assert.ok(dias.size >= 2, "ofrece varios días");
  // Nunca en domingo
  assert.ok(huecos.every((h) => new Date(h.inicio).getUTCDay() !== 0));
});

test("una visita agendada ocupa su hueco solo para ese comercial", () => {
  const [primero] = huecosLibres(agencia, "marta", [], LUNES_10H);
  const ocupado = [{ comercialId: "marta", inicio: primero.inicio, fin: primero.fin }];
  assert.equal(huecoValido(agencia, "marta", ocupado, LUNES_10H, primero.inicio), null);
  assert.ok(huecoValido(agencia, "javier", ocupado, LUNES_10H, primero.inicio));
});

test("rechaza horas inventadas fuera del calendario", () => {
  assert.equal(huecoValido(agencia, "marta", [], LUNES_10H, "2026-12-15T03:00:00.000Z"), null);
  assert.equal(huecoValido(agencia, "marta", [], LUNES_10H, "no es una fecha"), null);
});
