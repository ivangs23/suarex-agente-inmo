// Protección frente a SSRF: la app no debe conectarse, por encargo de un usuario, a direcciones
// internas (localhost, la red de Docker, la red local o los metadatos del proveedor de nube).

import dns from "node:dns/promises";
import net from "node:net";

/** ¿Es una IP privada, local, reservada o de metadatos? */
export function esIpInterna(ip: string): boolean {
  let v = ip.trim().toLowerCase();
  if (v.startsWith("[") && v.endsWith("]")) v = v.slice(1, -1);
  const mapeada = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapeada) v = mapeada[1];
  if (net.isIPv4(v)) {
    const [a, b] = v.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || // propia, privada, loopback
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 169 && b === 254) || // enlace local y metadatos de la nube
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224 // multicast y reservadas
    );
  }
  if (net.isIPv6(v)) {
    return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v) || v.startsWith("64:ff9b:") || v.startsWith("2001:db8");
  }
  return true; // lo que no se entiende, no se usa
}

/** Resolución de nombres (las pruebas la sustituyen para no depender de la red). */
export const dnsSeguro = { resolver: (h: string): Promise<{ address: string }[]> => dns.lookup(h, { all: true }) };

/** Lanza un error si el host es (o resuelve a) una dirección interna. */
export async function comprobarHostPublico(host: string, resolver: (h: string) => Promise<{ address: string }[]> = (h) => dnsSeguro.resolver(h)) {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) throw new Error("Esa dirección no es pública");
  if (net.isIP(h.replace(/^\[|\]$/g, ""))) {
    if (esIpInterna(h)) throw new Error("Esa dirección no es pública");
    return;
  }
  let ips: { address: string }[];
  try {
    ips = await resolver(h);
  } catch {
    throw new Error("No se encuentra ese servidor");
  }
  if (!ips.length || ips.some((x) => esIpInterna(x.address))) throw new Error("Esa dirección no es pública");
}

/** POST a una URL externa (webhook del CRM): solo https pública, sin redirecciones y con tiempo máximo. */
export async function postExterno(url: string, cuerpo: string, opciones: { timeoutMs?: number; comprobar?: typeof comprobarHostPublico } = {}) {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("Solo se admiten direcciones https");
  await (opciones.comprobar ?? comprobarHostPublico)(u.hostname);
  return fetch(u, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: cuerpo,
    redirect: "manual",
    signal: AbortSignal.timeout(opciones.timeoutMs ?? 10_000),
  });
}
