// Verificación en dos pasos con códigos de 6 cifras que cambian cada 30 s (TOTP, RFC 6238),
// compatible con Google Authenticator, Microsoft Authenticator, 1Password, Authy…

import crypto from "node:crypto";

const ALFABETO = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const PASO_SEGUNDOS = 30;

export function base32(b: Buffer): string {
  let bits = 0;
  let valor = 0;
  let s = "";
  for (const byte of b) {
    valor = (valor << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      s += ALFABETO[(valor >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) s += ALFABETO[(valor << (5 - bits)) & 31];
  return s;
}

export function deBase32(s: string): Buffer {
  const limpio = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let valor = 0;
  const bytes: number[] = [];
  for (const c of limpio) {
    const i = ALFABETO.indexOf(c);
    if (i < 0) throw new Error("Secreto no válido");
    valor = (valor << 5) | i;
    bits += 5;
    if (bits >= 8) {
      bytes.push((valor >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Secreto nuevo de 160 bits en base32 (lo que se mete en la app del móvil). */
export const secretoNuevo = () => base32(crypto.randomBytes(20));

export const pasoDe = (ms: number) => Math.floor(ms / 1000 / PASO_SEGUNDOS);

/** Código de 6 cifras para un paso de tiempo. */
export function codigoTotp(secreto: string, paso: number): string {
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(paso));
  const h = crypto.createHmac("sha1", deBase32(secreto)).update(contador).digest();
  const o = h[h.length - 1] & 15;
  const n = (h.readUInt32BE(o) & 0x7fffffff) % 1_000_000;
  return String(n).padStart(6, "0");
}

/**
 * Comprueba un código admitiendo ±1 paso (30 s de desfase del reloj del móvil). Devuelve el paso
 * que ha valido, o null. Un paso igual o anterior a `ultimoUsado` no vale: así un código que
 * alguien haya visto no se puede volver a usar.
 */
export function verificarTotp(secreto: string, codigo: string, ahoraMs: number, ultimoUsado = 0): number | null {
  const c = codigo.replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const actual = pasoDe(ahoraMs);
  for (const p of [actual - 1, actual, actual + 1]) {
    if (p <= ultimoUsado) continue;
    const esperado = codigoTotp(secreto, p);
    if (crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(c))) return p;
  }
  return null;
}

export function urlOtpauth(secreto: string, cuenta: string, emisor = "SuarEx") {
  const etiqueta = encodeURIComponent(`${emisor}:${cuenta}`);
  return `otpauth://totp/${etiqueta}?secret=${secreto}&issuer=${encodeURIComponent(emisor)}&algorithm=SHA1&digits=6&period=${PASO_SEGUNDOS}`;
}

/** Códigos de recuperación de un solo uso (por si se pierde el móvil): XXXX-XXXX-XXXX. */
export function codigosRecuperacion(n = 8): string[] {
  return Array.from({ length: n }, () => base32(crypto.randomBytes(8)).slice(0, 12).replace(/(.{4})(.{4})(.{4})/, "$1-$2-$3"));
}

export const hashRecuperacion = (c: string) => crypto.createHash("sha256").update(c.toUpperCase().replace(/[^A-Z2-7]/g, "")).digest("hex");
