import crypto from "node:crypto";
import { randomUUID } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import type { Db } from "./db/index.js";
import type { Rol, Usuario } from "./tipos.js";

const DURACION_SESION_MS = 14 * 24 * 3_600_000;
export const COOKIE = "sx_sesion";

export function hashContrasena(contrasena: string): string {
  const sal = crypto.randomBytes(16);
  const h = crypto.scryptSync(contrasena, sal, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${sal.toString("base64")}$${h.toString("base64")}`;
}

export function verificarContrasena(contrasena: string, guardado: string): boolean {
  const [tipo, sal, h] = guardado.split("$");
  if (tipo !== "scrypt") return false;
  const calc = crypto.scryptSync(contrasena, Buffer.from(sal, "base64"), 64, { N: 16384, r: 8, p: 1 });
  const esperado = Buffer.from(h, "base64");
  return calc.length === esperado.length && crypto.timingSafeEqual(calc, esperado);
}

const hashToken = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

const filaAUsuario = (f: any): Usuario => ({ id: f.id, agenciaId: f.agencia_id, email: f.email, nombre: f.nombre, rol: f.rol, comercialId: f.comercial_id });

export class Usuarios {
  constructor(private db: Db) {}

  async crear(d: { email: string; nombre: string; contrasena: string; rol: Rol; agenciaId: string | null; comercialId?: string | null }): Promise<Usuario> {
    if (d.contrasena.length < 10) throw new Error("La contraseña debe tener al menos 10 caracteres");
    if ((d.rol === "superadmin") !== (d.agenciaId === null)) throw new Error("Solo el superadmin va sin agencia");
    const id = randomUUID();
    await this.db.query(
      "insert into usuarios (id, agencia_id, email, nombre, hash, rol, comercial_id) values ($1, $2, lower($3), $4, $5, $6, $7)",
      [id, d.agenciaId, d.email.trim(), d.nombre, hashContrasena(d.contrasena), d.rol, d.comercialId ?? null],
    );
    return (await this.porId(id))!;
  }

  async porId(id: string) {
    const [f] = await this.db.query("select * from usuarios where id = $1", [id]);
    return f ? filaAUsuario(f) : undefined;
  }

  async deAgencia(agenciaId: string) {
    return (await this.db.query("select * from usuarios where agencia_id = $1 order by nombre", [agenciaId])).map(filaAUsuario);
  }

  async hayAlgunSuperadmin() {
    const [f] = await this.db.query("select 1 from usuarios where rol = 'superadmin' limit 1");
    return Boolean(f);
  }

  async borrar(agenciaId: string, id: string) {
    await this.db.query("delete from usuarios where agencia_id = $1 and id = $2", [agenciaId, id]);
  }

  async contrasenaCorrecta(id: string, contrasena: string) {
    const [f] = await this.db.query("select hash from usuarios where id = $1", [id]);
    return Boolean(f) && verificarContrasena(contrasena, f.hash);
  }

  async cambiarContrasena(id: string, contrasena: string) {
    if (contrasena.length < 10) throw new Error("La contraseña debe tener al menos 10 caracteres");
    await this.db.query("update usuarios set hash = $2 where id = $1", [id, hashContrasena(contrasena)]);
    await this.db.query("delete from sesiones where usuario_id = $1", [id]);
  }

  /** Devuelve el token de sesión (va en la cookie) o null si las credenciales no valen. */
  async iniciarSesion(email: string, contrasena: string): Promise<string | null> {
    const [f] = await this.db.query(
      `select u.* from usuarios u left join agencias a on a.id = u.agencia_id
       where u.email = lower($1) and (u.agencia_id is null or a.activa)`,
      [email.trim()],
    );
    // Siempre se calcula un hash para no revelar si el email existe por el tiempo de respuesta
    const ok = verificarContrasena(contrasena, f?.hash ?? "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAA");
    if (!f || !ok) return null;
    const token = crypto.randomBytes(32).toString("base64url");
    await this.db.query("insert into sesiones (id, usuario_id, expira) values ($1, $2, $3)", [hashToken(token), f.id, new Date(Date.now() + DURACION_SESION_MS).toISOString()]);
    await this.db.query("delete from sesiones where expira < now()");
    return token;
  }

  async usuarioDeSesion(token: string | undefined): Promise<Usuario | undefined> {
    if (!token) return undefined;
    const [f] = await this.db.query(
      `select u.* from sesiones s join usuarios u on u.id = s.usuario_id left join agencias a on a.id = u.agencia_id
       where s.id = $1 and s.expira > now() and (u.agencia_id is null or a.activa)`,
      [hashToken(token)],
    );
    return f ? filaAUsuario(f) : undefined;
  }

  async cerrarSesion(token: string) {
    await this.db.query("delete from sesiones where id = $1", [hashToken(token)]);
  }
}

export function leerCookie(req: Request, nombre: string): string | undefined {
  for (const parte of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = parte.trim().split("=");
    if (k === nombre) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export function ponerCookieSesion(res: Response, token: string | null) {
  const seguro = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    token
      ? `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${DURACION_SESION_MS / 1000}${seguro}`
      : `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${seguro}`,
  );
}

declare global {
  namespace Express {
    interface Request {
      usuario?: Usuario;
    }
  }
}

export function requiereSesion(usuarios: Usuarios) {
  return async (req: Request, res: Response, next: NextFunction) => {
    // Las peticiones que cambian datos deben ser JSON: con SameSite=Lax evita CSRF desde formularios de otros sitios
    if (req.method !== "GET" && !req.is("application/json")) return res.status(415).json({ error: "Se espera JSON" });
    req.usuario = await usuarioSeguro(usuarios, leerCookie(req, COOKIE));
    if (!req.usuario) return res.status(401).json({ error: "Inicia sesión" });
    next();
  };
}

async function usuarioSeguro(usuarios: Usuarios, token?: string) {
  try {
    return await usuarios.usuarioDeSesion(token);
  } catch {
    return undefined;
  }
}

/** Comprueba que el usuario puede tocar esa agencia (y con qué rol). */
export function puedeEnAgencia(u: Usuario, agenciaId: string, roles: Rol[] = ["admin", "comercial"]) {
  if (u.rol === "superadmin") return true;
  return u.agenciaId === agenciaId && roles.includes(u.rol);
}
