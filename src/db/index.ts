import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

/** Acceso mínimo a Postgres. Producción usa `pg`; los tests, PGlite (Postgres en memoria). */
export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
  cerrar(): Promise<void>;
}

// timestamptz y jsonb como valores JS normales
pg.types.setTypeParser(1184, (v) => new Date(v).toISOString());

export async function conectar(url: string): Promise<Db> {
  if (url === "memoria" || url.startsWith("pglite:")) {
    const { PGlite } = await import("@electric-sql/pglite");
    const dir = url.startsWith("pglite:") ? url.slice(7) : undefined;
    // PGlite no crea las carpetas intermedias (en Windows falla si ./datos no existe)
    if (dir) fs.mkdirSync(path.dirname(path.resolve(dir)), { recursive: true });
    const lite = new PGlite(dir);
    return {
      async query(sql, params) {
        const r = await lite.query<any>(sql, params as any[]);
        return r.rows.map(fechasAIso);
      },
      async exec(sql) {
        await lite.exec(sql);
      },
      cerrar: () => lite.close(),
    };
  }
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // Sin este manejador, un corte de la conexión (reinicio de Postgres, red) tumbaría el proceso
  pool.on("error", (e) => console.error("[postgres]", e.message));
  return {
    async query(sql, params) {
      const r = await pool.query(sql, params as any[]);
      return r.rows;
    },
    async exec(sql) {
      await pool.query(sql);
    },
    cerrar: () => pool.end(),
  };
}

function fechasAIso(fila: any) {
  for (const k in fila) if (fila[k] instanceof Date) fila[k] = fila[k].toISOString();
  return fila;
}

export async function migrar(db: Db) {
  const sql = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "esquema.sql"), "utf8");
  await db.exec(sql);
}
