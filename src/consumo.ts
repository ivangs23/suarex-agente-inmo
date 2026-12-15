// Consumo del modelo por agencia y mes, para el panel de SuarEx.
import type { Db } from "./db/index.js";
// Precios de la API de Anthropic en USD por millón de tokens (diciembre de 2026).
// La escritura en caché de 5 min cuesta 1,25 veces la entrada.

interface Precio {
  entrada: number;
  salida: number;
  cacheLectura: number;
}

const PRECIOS: Record<string, Precio> = {
  "claude-opus-5-5": { entrada: 4, salida: 20, cacheLectura: 0.2 },
  "claude-opus-5": { entrada: 5, salida: 25, cacheLectura: 0.5 },
  "claude-opus-4-8": { entrada: 5, salida: 25, cacheLectura: 0.5 },
  "claude-sonnet-5-5": { entrada: 2, salida: 10, cacheLectura: 0.1 },
  "claude-sonnet-5": { entrada: 2, salida: 10, cacheLectura: 0.2 },
  "claude-haiku-5-5": { entrada: 0.1, salida: 0.5, cacheLectura: 0.01 },
};

/** Lo que trae `usage` en cada respuesta del modelo (solo los campos que contamos). */
export interface UsoModelo {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

export interface FilaConsumo {
  modelo: string;
  llamadas: number;
  entrada: number;
  salida: number;
  cacheLectura: number;
  cacheEscritura: number;
}

/** Coste estimado en USD. Un modelo que no está en la tabla se cuenta al precio de Opus 5.5. */
export function costeUsd(f: Omit<FilaConsumo, "llamadas">): number {
  const p = PRECIOS[f.modelo] ?? PRECIOS["claude-opus-5-5"];
  return (f.entrada * p.entrada + f.salida * p.salida + f.cacheLectura * p.cacheLectura + f.cacheEscritura * p.entrada * 1.25) / 1_000_000;
}

export interface UsoAgencia {
  agenciaId: string;
  contactosNuevos: number;
  mensajesClientes: number;
  mensajesAsistente: number;
  mensajesEquipo: number;
  visitas: number;
  llamadas: number;
  tokens: number;
  costeUsd: number;
}

const num = (v: unknown) => Number(v ?? 0);

/** Uso de cada agencia en un mes (AAAA-MM, en UTC): contactos, mensajes, visitas y gasto del modelo. Sin los chats de prueba. */
export async function usoDelMes(db: Db, mes: string): Promise<UsoAgencia[]> {
  const desde = `${mes}-01T00:00:00Z`;
  const [a, m] = mes.split("-").map(Number);
  const hasta = new Date(Date.UTC(a, m, 1)).toISOString();
  const [agencias, leads, mensajes, visitas, consumo] = await Promise.all([
    db.query("select id from agencias"),
    db.query("select agencia_id, count(*) n from leads where not prueba and creado_en >= $1 and creado_en < $2 group by agencia_id", [desde, hasta]),
    db.query(
      `select m.agencia_id, m.de, count(*) n from mensajes m join leads l on l.id = m.lead_id
       where not l.prueba and m.en >= $1 and m.en < $2 group by m.agencia_id, m.de`,
      [desde, hasta],
    ),
    db.query("select agencia_id, count(*) n from visitas where creada_en >= $1 and creada_en < $2 and estado <> 'cancelada' group by agencia_id", [desde, hasta]),
    db.query("select * from consumo_ia where mes = $1", [mes]),
  ]);
  return agencias.map(({ id }) => {
    const deMsg = (de: string) => num(mensajes.find((f) => f.agencia_id === id && f.de === de)?.n);
    const filas = consumo.filter((f) => f.agencia_id === id);
    return {
      agenciaId: id,
      contactosNuevos: num(leads.find((f) => f.agencia_id === id)?.n),
      mensajesClientes: deMsg("lead"),
      mensajesAsistente: deMsg("agente"),
      mensajesEquipo: deMsg("comercial"),
      visitas: num(visitas.find((f) => f.agencia_id === id)?.n),
      llamadas: filas.reduce((s, f) => s + num(f.llamadas), 0),
      tokens: filas.reduce((s, f) => s + num(f.entrada) + num(f.salida) + num(f.cache_lectura) + num(f.cache_escritura), 0),
      costeUsd: filas.reduce(
        (s, f) => s + costeUsd({ modelo: f.modelo, entrada: num(f.entrada), salida: num(f.salida), cacheLectura: num(f.cache_lectura), cacheEscritura: num(f.cache_escritura) }),
        0,
      ),
    };
  });
}
