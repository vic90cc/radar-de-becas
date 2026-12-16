import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import type { EstadoHallazgo, Ejecucion, Hallazgo } from './tipos.ts';

export const ARCHIVO = 'hallazgos.json';

export async function leerEjecucion(carpeta: string): Promise<Ejecucion> {
  try {
    return JSON.parse(await readFile(path.join(carpeta, ARCHIVO), 'utf8'));
  } catch (e) {
    throw new Error(`No se encontró ${ARCHIVO} en "${carpeta}". ¿Es la carpeta de una ejecución? (${(e as Error).message})`);
  }
}

/** Escritura atómica para no dejar el archivo a medias. */
export async function guardarEjecucion(carpeta: string, ej: Ejecucion): Promise<void> {
  const destino = path.join(carpeta, ARCHIVO);
  await writeFile(destino + '.tmp', JSON.stringify(ej, null, 2) + '\n');
  await rename(destino + '.tmp', destino);
}

export async function cambiarEstado(
  carpeta: string,
  ids: string[],
  estado: EstadoHallazgo,
  nota?: string,
): Promise<Hallazgo[]> {
  const ej = await leerEjecucion(carpeta);
  const faltan = ids.filter((id) => !ej.hallazgos.some((h) => h.id === id));
  if (faltan.length) throw new Error(`No existen estos hallazgos: ${faltan.join(', ')}`);
  const cambiados = ej.hallazgos.filter((h) => ids.includes(h.id));
  for (const h of cambiados) {
    h.estado = estado;
    h.revisadoEn = new Date().toISOString();
    if (nota !== undefined) h.nota = nota;
  }
  await guardarEjecucion(carpeta, ej);
  return cambiados;
}
