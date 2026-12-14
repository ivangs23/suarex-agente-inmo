import type { Inmueble, Lead, Visita } from "./tipos.js";

/** Calendario iCalendar (RFC 5545) con las visitas de un comercial, para suscribirse desde Google o Outlook. */
export function calendarioIcs(o: {
  nombre: string;
  visitas: Visita[];
  leads: Map<string, Lead>;
  inmuebles: Map<string, Inmueble>;
  urlPanel: (leadId: string) => string;
  ahora: Date;
}): string {
  const fecha = (iso: string | Date) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lineas = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//SuarEx//Asistente de leads//ES", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${texto(o.nombre)}`, "X-PUBLISHED-TTL:PT15M"];
  for (const v of o.visitas) {
    const l = o.leads.get(v.leadId);
    const i = o.inmuebles.get(v.ref);
    const quien = l?.nombre ?? l?.telefono ?? l?.email ?? "Contacto";
    const descripcion = [
      `Contacto: ${[l?.nombre, l?.telefono, l?.email].filter(Boolean).join(" · ")}`,
      i ? `Inmueble: ${i.ref} · ${i.titulo}` : `Inmueble: ${v.ref}`,
      l?.cualificacion && Object.keys(l.cualificacion).length ? Object.entries(l.cualificacion).map(([k, x]) => `${k}: ${x}`).join("\n") : "",
      `Conversación: ${o.urlPanel(v.leadId)}`,
    ].filter(Boolean).join("\n");
    lineas.push(
      "BEGIN:VEVENT",
      `UID:${v.id}@suarex`,
      `DTSTAMP:${fecha(o.ahora)}`,
      `DTSTART:${fecha(v.inicio)}`,
      `DTEND:${fecha(v.fin)}`,
      `SUMMARY:${texto(`Visita ${v.ref} · ${quien}`)}`,
      `DESCRIPTION:${texto(descripcion)}`,
      ...(i?.direccion ? [`LOCATION:${texto(i.direccion)}`] : []),
      `STATUS:${v.estado === "cancelada" ? "CANCELLED" : "CONFIRMED"}`,
      "END:VEVENT",
    );
  }
  lineas.push("END:VCALENDAR");
  return lineas.map(plegar).join("\r\n") + "\r\n";
}

const texto = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Las líneas de más de 75 octetos se parten con CRLF + espacio. */
function plegar(linea: string) {
  const b = Buffer.from(linea, "utf8");
  if (b.length <= 75) return linea;
  const partes: string[] = [];
  let actual = "";
  for (const c of linea) {
    if (Buffer.byteLength(actual + c) > (partes.length ? 74 : 75)) {
      partes.push(actual);
      actual = "";
    }
    actual += c;
  }
  partes.push(actual);
  return partes.join("\r\n ");
}
