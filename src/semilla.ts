import fs from "node:fs";
import path from "node:path";
import type { Db } from "./db/index.js";
import { Agencias, configPorDefecto } from "./agencias.js";
import { Repo } from "./repo.js";
import type { AgenciaConfig, Inmueble } from "./tipos.js";

/** Crea la agencia de demostración (Inmobiliaria Brisa Mediterránea) con su equipo e inmuebles. */
export async function crearAgenciaDemo(db: Db) {
  const dir = path.join(process.cwd(), "demo");
  const base = JSON.parse(fs.readFileSync(path.join(dir, "agencia.json"), "utf8"));
  const inmuebles: Inmueble[] = JSON.parse(fs.readFileSync(path.join(dir, "inmuebles.json"), "utf8"));
  const { nombre, comerciales, ...resto } = base;
  const config: AgenciaConfig = { ...configPorDefecto(nombre), ...resto };

  const agencias = new Agencias(db);
  const agencia = await agencias.crear({ nombre, slug: "demo", modoDemo: true, config });
  const repo = new Repo(db, agencia.id);
  const ids: Record<string, string> = {};
  for (const c of comerciales) ids[c.id] = await repo.guardarComercial({ nombre: c.nombre, email: c.email, telefono: c.telefono, zonas: c.zonas, activo: true });
  for (const i of inmuebles) await repo.guardarInmueble({ ...i, comercial: ids[i.comercial] });
  return agencia;
}
