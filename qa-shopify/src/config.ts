import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface Configuracion {
  agencia: { nombre: string; logo?: string };
  busquedas: { termino: string; palabrasEsperadas?: string[] }[];
  productos: string[];
  /** Descubre productos extra con /products.json además de los listados. */
  descubrirProductos: { activo: boolean; limite: number };
  /** Precio máximo (en la moneda de la tienda) que se considera "sospechoso". */
  umbralPrecio: number;
  ritmo: { pausaMinMs: number; variacionMs: number };
}

export const PAUSA_MINIMA_REMOTA_MS = 2000;

const esLocal = (url: string) => {
  const h = new URL(url).hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
};

function error(msg: string): never {
  throw new Error(`Configuración inválida: ${msg}`);
}

/**
 * Lee y valida el archivo de configuración. La ruta del logo se resuelve
 * relativa al archivo de configuración.
 */
export async function cargarConfiguracion(archivo: string, urlTienda: string): Promise<Configuracion> {
  let crudo: any;
  try {
    crudo = JSON.parse(await readFile(archivo, 'utf8'));
  } catch (e) {
    error(`no se pudo leer ${archivo}: ${(e as Error).message}`);
  }

  if (!crudo?.agencia?.nombre || typeof crudo.agencia.nombre !== 'string') error('falta "agencia.nombre"');
  const logo = crudo.agencia.logo ? path.resolve(path.dirname(archivo), crudo.agencia.logo) : undefined;

  const busquedas = (crudo.busquedas ?? []).map((b: any) =>
    typeof b === 'string' ? { termino: b } : b,
  );
  for (const b of busquedas) if (!b?.termino) error('cada búsqueda necesita "termino"');

  const productos: string[] = crudo.productos ?? [];
  if (!Array.isArray(productos) || productos.some((p) => typeof p !== 'string'))
    error('"productos" debe ser una lista de handles o URLs de producto');

  const ritmo = {
    pausaMinMs: Number(crudo.ritmo?.pausaMinMs ?? 3000),
    variacionMs: Number(crudo.ritmo?.variacionMs ?? 1500),
  };
  // Límite de seguridad: contra tiendas reales nunca se baja de la pausa mínima.
  if (!esLocal(urlTienda) && ritmo.pausaMinMs < PAUSA_MINIMA_REMOTA_MS) ritmo.pausaMinMs = PAUSA_MINIMA_REMOTA_MS;

  return {
    agencia: { nombre: crudo.agencia.nombre, logo },
    busquedas,
    productos: productos.map(normalizarHandle),
    descubrirProductos: {
      activo: Boolean(crudo.descubrirProductos?.activo ?? false),
      limite: Math.min(Number(crudo.descubrirProductos?.limite ?? 20), 50),
    },
    umbralPrecio: Number(crudo.umbralPrecio ?? 1),
    ritmo,
  };
}

/** Acepta "mi-producto", "/products/mi-producto" o una URL completa. */
export function normalizarHandle(p: string): string {
  const m = p.match(/\/products\/([^/?#]+)/);
  return (m ? m[1] : p).trim();
}
