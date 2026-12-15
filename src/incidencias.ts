// Incidencias de las agencias hacia SuarEx (soporte). Las abre una persona de la agencia desde el
// panel o por Telegram, o la propia app cuando detecta un fallo (buzón, calendario, WhatsApp…).
// Las automáticas se agrupan por «clave» (una abierta por problema) y se cierran solas al arreglarse.

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db } from "./db/index.js";

export type TipoIncidencia = "fallo" | "duda" | "peticion" | "automatica";
export type EstadoIncidencia = "abierta" | "en_curso" | "resuelta";

export interface MensajeIncidencia {
  id: string;
  de: "agencia" | "suarex" | "sistema";
  autor: string | null;
  texto: string;
  en: string;
}

export interface Incidencia {
  id: string;
  agenciaId: string;
  agenciaNombre?: string;
  tipo: TipoIncidencia;
  titulo: string;
  estado: EstadoIncidencia;
  autorId: string | null;
  autor: string | null;
  contexto: Record<string, unknown>;
  clave: string | null;
  creadaEn: string;
  actualizadaEn: string;
  /** Quién habló el último: si es la agencia, SuarEx tiene algo pendiente. */
  ultimoDe: "agencia" | "suarex" | "sistema";
  mensajes?: MensajeIncidencia[];
}

export const esquemaIncidencia = z.object({
  tipo: z.enum(["fallo", "duda", "peticion"]),
  titulo: z.string().trim().min(3).max(120),
  texto: z.string().trim().min(3).max(5000),
  contexto: z
    .object({
      pantalla: z.string().max(200).optional(),
      navegador: z.string().max(300).optional(),
      errores: z.array(z.string().max(500)).max(10).optional(),
    })
    .optional(),
});

export const esquemaRespuesta = z.object({
  texto: z.string().trim().min(1).max(5000),
  estado: z.enum(["abierta", "en_curso", "resuelta"]).optional(),
});

const fila = (f: any): Incidencia => ({
  id: f.id,
  agenciaId: f.agencia_id,
  agenciaNombre: f.agencia_nombre ?? undefined,
  tipo: f.tipo,
  titulo: f.titulo,
  estado: f.estado,
  autorId: f.autor_id ?? null,
  autor: f.autor ?? null,
  contexto: f.contexto ?? {},
  clave: f.clave ?? null,
  creadaEn: new Date(f.creada_en).toISOString(),
  actualizadaEn: new Date(f.actualizada_en).toISOString(),
  ultimoDe: f.ultimo_de ?? "agencia",
});

const SELECT = `select i.*, a.nombre as agencia_nombre,
  (select m.de from incidencia_mensajes m where m.incidencia_id = i.id order by m.en desc, m.n desc limit 1) as ultimo_de
  from incidencias i join agencias a on a.id = i.agencia_id`;

export class Incidencias {
  constructor(
    private db: Db,
    private ahora: () => Date = () => new Date(),
  ) {}

  /** Abre una incidencia de una persona de la agencia, con su primer mensaje. */
  async abrir(d: { agenciaId: string; autorId: string | null; autor: string | null; tipo: TipoIncidencia; titulo: string; texto: string; contexto?: Record<string, unknown>; clave?: string | null }) {
    const id = randomUUID();
    const ahora = this.ahora();
    await this.db.query(
      `insert into incidencias (id, agencia_id, tipo, titulo, estado, autor_id, autor, contexto, clave, creada_en, actualizada_en)
       values ($1, $2, $3, $4, 'abierta', $5, $6, $7::jsonb, $8, $9, $9)`,
      [id, d.agenciaId, d.tipo, d.titulo, d.autorId, d.autor, JSON.stringify(d.contexto ?? {}), d.clave ?? null, ahora],
    );
    await this.anadirMensaje(id, { de: d.tipo === "automatica" ? "sistema" : "agencia", autor: d.autor, texto: d.texto });
    return (await this.porId(id))!;
  }

  /**
   * Fallo detectado por la app. Si ya hay una abierta con la misma clave, no se duplica (se
   * actualiza el detalle si ha cambiado). Devuelve la incidencia y si es nueva.
   */
  async automatica(agenciaId: string, clave: string, titulo: string, detalle: string) {
    const [abierta] = await this.db.query(`${SELECT} where i.agencia_id = $1 and i.clave = $2 and i.estado <> 'resuelta' limit 1`, [agenciaId, clave]);
    if (abierta) {
      const [ultimo] = await this.db.query("select texto from incidencia_mensajes where incidencia_id = $1 and de = 'sistema' order by en desc, n desc limit 1", [abierta.id]);
      if (ultimo?.texto !== detalle) await this.anadirMensaje(abierta.id, { de: "sistema", autor: null, texto: detalle });
      return { incidencia: fila(abierta), nueva: false };
    }
    return { incidencia: await this.abrir({ agenciaId, autorId: null, autor: null, tipo: "automatica", titulo, texto: detalle, clave }), nueva: true };
  }

  /** El problema automático ya no se da: se cierra la incidencia, si había una abierta. */
  async resolverAutomatica(agenciaId: string, clave: string) {
    const abiertas = await this.db.query("select id from incidencias where agencia_id = $1 and clave = $2 and estado <> 'resuelta'", [agenciaId, clave]);
    for (const f of abiertas) {
      await this.anadirMensaje(f.id, { de: "sistema", autor: null, texto: "Se ha resuelto solo: vuelve a funcionar." });
      await this.db.query("update incidencias set estado = 'resuelta', actualizada_en = $2 where id = $1", [f.id, this.ahora()]);
    }
    return abiertas.length;
  }

  async anadirMensaje(incidenciaId: string, m: { de: MensajeIncidencia["de"]; autor: string | null; texto: string }) {
    const ahora = this.ahora();
    await this.db.query("insert into incidencia_mensajes (id, incidencia_id, de, autor, texto, en) values ($1, $2, $3, $4, $5, $6)", [
      randomUUID(),
      incidenciaId,
      m.de,
      m.autor,
      m.texto,
      ahora,
    ]);
    await this.db.query("update incidencias set actualizada_en = $2 where id = $1", [incidenciaId, ahora]);
  }

  async cambiarEstado(id: string, estado: EstadoIncidencia) {
    await this.db.query("update incidencias set estado = $2, actualizada_en = $3 where id = $1", [id, estado, this.ahora()]);
  }

  async porId(id: string, agenciaId?: string): Promise<Incidencia | undefined> {
    const [f] = await this.db.query(`${SELECT} where i.id = $1 ${agenciaId ? "and i.agencia_id = $2" : ""}`, agenciaId ? [id, agenciaId] : [id]);
    if (!f) return undefined;
    const inc = fila(f);
    const ms = await this.db.query("select * from incidencia_mensajes where incidencia_id = $1 order by en, n", [id]);
    inc.mensajes = ms.map((m) => ({ id: m.id, de: m.de, autor: m.autor ?? null, texto: m.texto, en: new Date(m.en).toISOString() }));
    return inc;
  }

  /** Las de una agencia, o todas (superadmin). Abiertas primero, luego las más recientes. */
  async listar(o: { agenciaId?: string; estado?: EstadoIncidencia | "pendientes" } = {}): Promise<Incidencia[]> {
    const conds: string[] = [];
    const vals: unknown[] = [];
    if (o.agenciaId) {
      vals.push(o.agenciaId);
      conds.push(`i.agencia_id = $${vals.length}`);
    }
    if (o.estado === "pendientes") conds.push("i.estado <> 'resuelta'");
    else if (o.estado) {
      vals.push(o.estado);
      conds.push(`i.estado = $${vals.length}`);
    }
    const filas = await this.db.query(
      `${SELECT} ${conds.length ? "where " + conds.join(" and ") : ""}
       order by case when i.estado = 'resuelta' then 1 else 0 end, i.actualizada_en desc limit 300`,
      vals,
    );
    return filas.map(fila);
  }
}
