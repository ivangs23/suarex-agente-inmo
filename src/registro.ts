// Registro de seguridad: entradas al panel de SuarEx, intentos fallidos, verificación en dos pasos
// y cada cambio que hace el superadmin. Se enseña en /admin y no se borra desde la app.

import type { Request } from "express";
import type { Db } from "./db/index.js";

export type AccionRegistro =
  | "entrada"
  | "entrada_fallida"
  | "codigo_fallido"
  | "cuenta_bloqueada"
  | "dos_pasos_activada"
  | "codigos_recuperacion_nuevos"
  | "sesiones_cerradas"
  | "acceso_denegado"
  | "agencia_creada"
  | "agencia_cambiada"
  | "incidencia_respondida"
  | "incidencia_estado"
  | "contrasena_cambiada"
  | "salida"
  | "dos_pasos_quitada";

export interface EntradaRegistro {
  id: number;
  en: string;
  usuarioId: string | null;
  email: string | null;
  accion: AccionRegistro;
  detalle: Record<string, unknown>;
  ip: string | null;
  navegador: string | null;
}

export class Registro {
  constructor(private db: Db) {}

  async anotar(req: Request | null, accion: AccionRegistro, d: { usuarioId?: string | null; email?: string | null; detalle?: Record<string, unknown> } = {}) {
    try {
      await this.db.query("insert into registro_seguridad (usuario_id, email, accion, detalle, ip, navegador) values ($1, $2, $3, $4::jsonb, $5, $6)", [
        d.usuarioId ?? null,
        d.email ? d.email.trim().toLowerCase().slice(0, 200) : null,
        accion,
        JSON.stringify(d.detalle ?? {}),
        req?.ip ?? null,
        req ? String(req.header("user-agent") ?? "").slice(0, 300) : null,
      ]);
    } catch (e) {
      // El registro nunca debe tumbar una petición
      console.error("[registro]", (e as Error).message);
    }
  }

  async ultimas(limite = 100): Promise<EntradaRegistro[]> {
    const filas = await this.db.query("select * from registro_seguridad order by en desc, id desc limit $1", [Math.min(Math.max(limite, 1), 500)]);
    return filas.map((f: any) => ({ id: Number(f.id), en: f.en, usuarioId: f.usuario_id, email: f.email, accion: f.accion, detalle: f.detalle ?? {}, ip: f.ip, navegador: f.navegador }));
  }
}
