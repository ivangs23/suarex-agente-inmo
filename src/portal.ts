/**
 * Lectura de los emails de aviso que mandan los portales inmobiliarios cuando
 * alguien pregunta por un anuncio. Cada portal usa su propio formato: aquí se
 * reconoce un formato genérico «Clave: valor». Para un cliente real se añade un
 * lector por portal (o extracción con el modelo) con ejemplos de sus emails.
 */

export interface LeadPortal {
  portal: string;
  ref?: string;
  nombre?: string;
  email?: string;
  telefono?: string;
  mensaje: string;
}

const CLAVES: Record<string, keyof LeadPortal> = {
  portal: "portal",
  referencia: "ref",
  "referencia del anuncio": "ref",
  ref: "ref",
  nombre: "nombre",
  email: "email",
  "correo electronico": "email",
  telefono: "telefono",
  mensaje: "mensaje",
};

function norm(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

export function esEmailDePortal(asunto: string, texto: string): boolean {
  return /nuevo (contacto|mensaje|interesado)/i.test(asunto) && /referencia/i.test(texto) && /tel[eé]fono/i.test(texto);
}

export function leerEmailPortal(asunto: string, texto: string, remitente = ""): LeadPortal {
  const res: Partial<LeadPortal> = {};
  const lineas = texto.split(/\r?\n/);
  for (let i = 0; i < lineas.length; i++) {
    const m = lineas[i].match(/^\s*([^:]{2,30}):\s*(.*)$/);
    if (!m) continue;
    const clave = CLAVES[norm(m[1])];
    if (!clave) continue;
    if (clave === "mensaje") {
      // El mensaje puede ocupar varias líneas hasta el final o hasta una línea en blanco doble
      res.mensaje = [m[2], ...lineas.slice(i + 1)].join("\n").trim();
      break;
    }
    (res as any)[clave] = m[2].trim();
  }
  res.ref ??= asunto.match(/\b([A-Z]{2,4}-\d{2,6})\b/)?.[1];
  res.portal ??= remitente.split("@")[1]?.split(".")[0] ?? "portal";
  return { mensaje: "", ...res } as LeadPortal;
}

export function emailDePortalDeEjemplo(d: LeadPortal & { titulo?: string }) {
  return {
    asunto: `Nuevo contacto para tu anuncio ${d.ref ?? ""}${d.titulo ? " · " + d.titulo : ""}`,
    texto: `Has recibido un nuevo mensaje de una persona interesada en tu anuncio.

Portal: ${d.portal}
Referencia: ${d.ref ?? ""}
Nombre: ${d.nombre ?? ""}
Email: ${d.email ?? ""}
Teléfono: ${d.telefono ?? ""}
Mensaje: ${d.mensaje}`,
  };
}
