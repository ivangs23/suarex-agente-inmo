// Utilidades de fecha en la zona horaria de la agencia, sin dependencias externas.

const DIAS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];

function partes(fecha: Date, zona: string) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: zona,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const p: Record<string, number> = {};
  for (const x of fmt.formatToParts(fecha)) if (x.type !== "literal") p[x.type] = Number(x.value);
  return p as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Diferencia en ms entre la hora local de `zona` y UTC en ese instante. */
function desfase(fecha: Date, zona: string): number {
  const p = partes(fecha, zona);
  const comoUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return comoUtc - Math.floor(fecha.getTime() / 1000) * 1000;
}

/** Convierte fecha y hora locales de la agencia (p. ej. 2026-12-15 y 10:30) a un Date en UTC. */
export function localAUtc(ymd: string, hhmm: string, zona: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const aprox = Date.UTC(y, m - 1, d, h, mi);
  let res = aprox - desfase(new Date(aprox), zona);
  // Segunda pasada por si el cambio de hora cae entre medias
  res = aprox - desfase(new Date(res), zona);
  return new Date(res);
}

export function fechaLocal(fecha: Date, zona: string): string {
  const p = partes(fecha, zona);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Hora local "HH:MM" en la zona de la agencia. */
export function horaLocal(fecha: Date, zona: string): string {
  const p = partes(fecha, zona);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function diaSemana(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** AAAA-MM-DD + n meses (si el día no existe en ese mes, el último día del mes). */
export function sumarMeses(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const ultimo = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, ultimo)).padStart(2, "0")}`;
}

export function sumarDias(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const f = new Date(Date.UTC(y, m - 1, d + n));
  return f.toISOString().slice(0, 10);
}

/** Texto legible para el cliente: "martes 15 de diciembre, 10:30". */
export function legible(fecha: Date, zona: string): string {
  return new Intl.DateTimeFormat("es-ES", {
    timeZone: zona,
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  }).format(fecha);
}

/** Para mensajes al cliente: "miércoles 16 de diciembre a las 10:00". */
export function diaYHora(fecha: Date, zona: string): string {
  const p = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("es-ES", { timeZone: zona, ...o }).format(fecha);
  return `${p({ weekday: "long" })} ${p({ day: "numeric" })} de ${p({ month: "long" })} a las ${p({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
}

/** Medianoche siguiente (inicio del día de mañana) en la zona horaria indicada. */
export function finDelDia(ahora: Date, zona: string): Date {
  return localAUtc(sumarDias(fechaLocal(ahora, zona), 1), "00:00", zona);
}
