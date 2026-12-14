import crypto from "node:crypto";

/**
 * Cifrado AES-256-GCM para guardar en la base de datos las credenciales de
 * cada agencia (token de WhatsApp...). La clave sale de CLAVE_CIFRADO (32 bytes en base64).
 */
function clave(): Buffer {
  const b64 = process.env.CLAVE_CIFRADO;
  if (!b64) {
    if (process.env.NODE_ENV === "production") throw new Error("Falta CLAVE_CIFRADO en el entorno");
    return crypto.createHash("sha256").update("solo-desarrollo-no-usar-en-produccion").digest();
  }
  const k = Buffer.from(b64, "base64");
  if (k.length !== 32) throw new Error("CLAVE_CIFRADO debe ser 32 bytes en base64 (openssl rand -base64 32)");
  return k;
}

export function cifrar(texto: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", clave(), iv);
  const datos = Buffer.concat([c.update(texto, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), datos.toString("base64")].join(".");
}

export function descifrar(token: string): string {
  const [v, iv, tag, datos] = token.split(".");
  if (v !== "v1") throw new Error("Formato de cifrado desconocido");
  const d = crypto.createDecipheriv("aes-256-gcm", clave(), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(datos, "base64")), d.final()]).toString("utf8");
}

export function tokenAleatorio(bytes = 24) {
  return crypto.randomBytes(bytes).toString("base64url");
}
