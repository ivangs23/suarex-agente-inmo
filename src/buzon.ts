// Lee el buzón de la agencia por IMAP (Gmail con contraseña de aplicación, Hostinger, Outlook…).
// Solo lee: no marca como leído, no mueve y no borra. Recuerda el último UID visto para no
// procesar nada dos veces y, al conectar, empieza por los correos que lleguen desde ese momento.

import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";
import { normalizarEmailEntrante, type EmailEntrante } from "./emailEntrante.js";
import { comprobarHostPublico } from "./redSegura.js";

export interface CredencialesBuzon {
  host: string;
  puerto: number;
  usuario: string;
  contrasena: string;
}

/** Hasta dónde se ha leído. uidValidity cambia si el servidor renumera la carpeta. */
export interface PosicionBuzon {
  uidValidity: string;
  ultimoUid: number;
}

export interface LecturaBuzon {
  posicion: PosicionBuzon;
  correos: EmailEntrante[];
}

/** Lo que la app necesita de un servidor IMAP (en las pruebas se usa uno falso). */
export interface ClienteBuzon {
  /** Comprueba usuario y contraseña. Lanza un error legible si falla. */
  probar(cred: CredencialesBuzon): Promise<void>;
  /** Correos nuevos desde la posición. Sin posición, solo devuelve dónde empezar. */
  leer(cred: CredencialesBuzon, desde: PosicionBuzon | null, maximo: number): Promise<LecturaBuzon>;
}

export const MAXIMO_POR_VUELTA = 30;

/** «SuarEx <x@y.es>» → «x@y.es» (para no leer como cliente lo que envía la propia app). */
export const leerDireccionDe = (s: string) => (s.match(/<([^>]+)>/)?.[1] ?? s).trim().toLowerCase();

export const servidorPorDefecto = (usuario: string) => {
  const dominio = usuario.split("@")[1]?.toLowerCase() ?? "";
  if (["gmail.com", "googlemail.com"].includes(dominio)) return "imap.gmail.com";
  if (["outlook.com", "hotmail.com", "hotmail.es", "live.com"].includes(dominio)) return "outlook.office365.com";
  if (["yahoo.com", "yahoo.es"].includes(dominio)) return "imap.mail.yahoo.com";
  return "";
};

function mensajeDeError(e: unknown): string {
  const x = e as { authenticationFailed?: boolean; code?: string; responseText?: string; message?: string };
  if (x.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials/i.test(x.responseText ?? "")) {
    return "El servidor no acepta el email o la contraseña. En Gmail hace falta una contraseña de aplicación (con la verificación en dos pasos activada), no la contraseña normal.";
  }
  if (x.code === "ENOTFOUND") return "No se encuentra ese servidor IMAP. Revisa el nombre.";
  if (x.code === "ETIMEDOUT" || x.code === "ECONNREFUSED") return "No se puede conectar con el servidor IMAP. Revisa el servidor y el puerto.";
  return x.responseText || x.message || "Error desconocido al conectar con el buzón";
}

function cliente(cred: CredencialesBuzon) {
  return new ImapFlow({
    host: cred.host,
    port: cred.puerto,
    secure: cred.puerto === 993,
    auth: { user: cred.usuario, pass: cred.contrasena },
    logger: false,
    socketTimeout: 60_000,
  });
}

const direccion = (a: AddressObject | AddressObject[] | undefined) => {
  const v = (Array.isArray(a) ? a[0] : a)?.value?.[0];
  return v?.address ? (v.name ? `${v.name} <${v.address}>` : v.address) : "";
};

/** Convierte un mensaje RFC 822 en el formato del motor. */
export async function leerMensaje(fuente: Buffer | string): Promise<EmailEntrante | null> {
  const m = await simpleParser(fuente);
  const cabeceras: Record<string, string> = {};
  for (const [k, v] of m.headers) cabeceras[k.toLowerCase()] = typeof v === "string" ? v : JSON.stringify(v);
  return normalizarEmailEntrante({
    from: direccion(m.from),
    subject: m.subject ?? "",
    text: m.text ?? "",
    html: typeof m.html === "string" ? m.html : undefined,
    headers: cabeceras,
  });
}

/** Puertos de IMAP que se aceptan: los habituales o uno alto (nunca 22, 80, 5432…). */
export const puertoImapValido = (p: number) => Number.isInteger(p) && (p === 143 || p === 993 || (p >= 1024 && p <= 65535));

export const imapReal: ClienteBuzon = {
  async probar(cred) {
    // Nunca contra la red interna del servidor (SSRF): ni localhost, ni Docker, ni la red local
    await comprobarHostPublico(cred.host);
    const c = cliente(cred);
    try {
      await c.connect();
      await c.mailboxOpen("INBOX", { readOnly: true });
    } catch (e) {
      throw new Error(mensajeDeError(e));
    } finally {
      await c.logout().catch(() => {});
    }
  },

  async leer(cred, desde, maximo) {
    await comprobarHostPublico(cred.host);
    const c = cliente(cred);
    try {
      await c.connect();
      const caja = await c.mailboxOpen("INBOX", { readOnly: true });
      const validez = String(caja.uidValidity);
      const inicio = { uidValidity: validez, ultimoUid: Math.max(0, caja.uidNext - 1) };
      // Primera vez, o el servidor ha renumerado la carpeta: se empieza desde ahora
      if (!desde || desde.uidValidity !== validez) return { posicion: inicio, correos: [] };
      if (caja.uidNext - 1 <= desde.ultimoUid) return { posicion: desde, correos: [] };

      const fuentes: { uid: number; source: Buffer }[] = [];
      for await (const m of c.fetch(`${desde.ultimoUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
        // «N:*» devuelve el último aunque sea anterior a N
        if (m.uid > desde.ultimoUid && m.source) fuentes.push({ uid: m.uid, source: m.source });
      }
      fuentes.sort((a, b) => a.uid - b.uid);
      const lote = fuentes.slice(0, maximo);
      const correos: EmailEntrante[] = [];
      for (const f of lote) {
        const e = await leerMensaje(f.source).catch(() => null);
        if (e) correos.push(e);
      }
      const ultimoUid = lote.length ? lote[lote.length - 1].uid : desde.ultimoUid;
      return { posicion: { uidValidity: validez, ultimoUid }, correos };
    } catch (e) {
      throw new Error(mensajeDeError(e));
    } finally {
      await c.logout().catch(() => {});
    }
  },
};
