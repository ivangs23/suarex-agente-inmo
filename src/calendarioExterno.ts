// Calendario externo de cada comercial (Google, Outlook, iCloud) leído por su dirección secreta
// en formato iCal. Solo se guardan las franjas ocupadas (inicio y fin): ni títulos ni descripciones.

import ical, { type VEvent } from "node-ical";
import { localAUtc, sumarDias } from "./tiempo.js";

export interface Franja {
  inicio: string; // ISO UTC
  fin: string;
}

/** Descarga el .ics (en las pruebas se sustituye). */
export type DescargarIcs = (url: string) => Promise<string>;

const HOSTS = [/^calendar\.google\.com$/, /^outlook\.office365\.com$/, /^outlook\.live\.com$/, /^p\d+-caldav\.icloud\.com$/, /^caldav\.icloud\.com$/];
const MAX_BYTES = 5 * 1024 * 1024;

/** Valida la dirección secreta y la deja en https. Solo proveedores conocidos (evita que se use para llamar a otros servidores). */
export function normalizarUrlCalendario(s: string): string {
  const limpia = s.trim().replace(/^webcals?:\/\//i, "https://");
  let u: URL;
  try {
    u = new URL(limpia);
  } catch {
    throw new Error("Esa dirección no es válida. Copia la «Dirección secreta en formato iCal» del calendario.");
  }
  if (u.protocol !== "https:" || !HOSTS.some((h) => h.test(u.hostname.toLowerCase()))) {
    throw new Error("Solo se admiten direcciones de Google Calendar, Outlook o iCloud (la «dirección secreta en formato iCal»).");
  }
  if (u.hostname === "calendar.google.com" && !/\/private-[^/]+\//.test(u.pathname) && !u.pathname.includes("/public/")) {
    throw new Error("En Google usa la «Dirección secreta en formato iCal» (contiene /private-…/basic.ics).");
  }
  return u.toString();
}

export const descargarReal: DescargarIcs = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "follow", headers: { Accept: "text/calendar" } });
  if (r.status === 404 || r.status === 403 || r.status === 401) throw new Error("El calendario ya no es accesible: puede que se haya cambiado la dirección secreta.");
  if (!r.ok) throw new Error(`El calendario respondió con un error (${r.status})`);
  const texto = await r.text();
  if (texto.length > MAX_BYTES) throw new Error("El calendario es demasiado grande");
  if (!texto.includes("BEGIN:VCALENDAR")) throw new Error("Esa dirección no devuelve un calendario iCal");
  return texto;
};

/** Fecha «de todo el día» (Date que node-ical crea a medianoche) → AAAA-MM-DD. */
function ymdDe(d: Date & { dateOnly?: boolean }): string {
  // node-ical crea las fechas de todo el día en hora local del servidor
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

/**
 * Franjas ocupadas entre «desde» y «hasta». Ignora los eventos cancelados y los marcados como
 * «disponible» (TRANSP:TRANSPARENT). Los de todo el día ocupan el día entero en la zona de la agencia.
 */
export function franjasOcupadas(ics: string, desde: Date, hasta: Date, zona: string): Franja[] {
  const datos = ical.sync.parseICS(ics);
  const franjas: Franja[] = [];
  for (const x of Object.values(datos)) {
    if (!x || x.type !== "VEVENT") continue;
    const ev = x as VEvent;
    if (ev.transparency === "TRANSPARENT" || ev.status === "CANCELLED") continue;
    let instancias;
    try {
      instancias = ical.expandRecurringEvent(ev, { from: desde, to: hasta, expandOngoing: true, maxIterations: 5000 });
    } catch {
      continue;
    }
    for (const i of instancias) {
      const ov = i.event as VEvent | undefined;
      if (ov && (ov.transparency === "TRANSPARENT" || ov.status === "CANCELLED")) continue;
      let ini: Date;
      let fin: Date;
      if (i.isFullDay) {
        const a = ymdDe(i.start as Date);
        const b = i.end ? ymdDe(i.end as Date) : sumarDias(a, 1);
        ini = localAUtc(a, "00:00", zona);
        fin = localAUtc(b > a ? b : sumarDias(a, 1), "00:00", zona);
      } else {
        ini = new Date(i.start as Date);
        fin = i.end ? new Date(i.end as Date) : new Date(ini.getTime() + 60 * 60_000);
      }
      if (!(fin > ini) || fin <= desde || ini >= hasta) continue;
      franjas.push({ inicio: ini.toISOString(), fin: fin.toISOString() });
    }
  }
  franjas.sort((a, b) => a.inicio.localeCompare(b.inicio));
  return franjas.slice(0, 2000);
}
