import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface Configuracion {
  agencia: { nombre: string; logo?: string };
  busquedas: { termino: string; palabrasEsperadas?: string[] }[];
  /** Handles o URLs que siempre se evalúan, además de los encontrados. */
  productos: string[];
  /** Palabras que delatan productos internos. */
  palabrasClave: string[];
  /** Frases que anulan una coincidencia (p. ej. "a prueba de agua"). */
  exclusiones: string[];
  /** Páginas de 250 productos a leer de /products.json. */
  paginasCatalogo: number;
  /** Precio máximo (en la moneda de la tienda) que se considera sospechoso. */
  umbralPrecio: number;
  /** Productos que se abren como máximo por tienda (tope duro: 20). */
  maxProductos: number;
  ritmo: { pausaMinMs: number; variacionMs: number };
  /**
   * Producto normal para el control positivo de esta tienda (handle), si se
   * indicó en "controlPositivo": { "<dominio>": "<handle o URL>" }. Si no, la
   * herramienta elige uno del catálogo.
   */
  controlPositivo?: string;
}

export const PAUSA_MINIMA_REMOTA_MS = 2000;
export const MAX_PRODUCTOS = 20;
export const PALABRAS_CLAVE = ['REGALO', 'BONIFICACIÓN', 'TESTER', 'MUESTRA', 'PRUEBA'];
export const EXCLUSIONES = ['a prueba de'];

const esLocal = (url: string) => {
  const h = new URL(url).hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
};

function error(msg: string): never {
  throw new Error(`Configuración inválida: ${msg}`);
}

const listaDeTextos = (v: unknown, nombre: string, defecto: string[]) => {
  if (v === undefined) return defecto;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) error(`"${nombre}" debe ser una lista de textos`);
  return v as string[];
};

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

  const busquedas = (crudo.busquedas ?? []).map((b: any) => (typeof b === 'string' ? { termino: b } : b));
  for (const b of busquedas) if (!b?.termino) error('cada búsqueda necesita "termino"');

  const productos = listaDeTextos(crudo.productos, 'productos', []);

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
    palabrasClave: listaDeTextos(crudo.palabrasClave, 'palabrasClave', PALABRAS_CLAVE),
    exclusiones: listaDeTextos(crudo.exclusiones, 'exclusiones', EXCLUSIONES),
    paginasCatalogo: Math.max(1, Math.min(Number(crudo.paginasCatalogo ?? 4), 20)),
    umbralPrecio: Number(crudo.umbralPrecio ?? 1),
    maxProductos: Math.max(1, Math.min(Number(crudo.maxProductos ?? MAX_PRODUCTOS), MAX_PRODUCTOS)),
    ritmo,
    controlPositivo: controlDeTienda(crudo.controlPositivo, urlTienda),
  };
}

function controlDeTienda(v: unknown, urlTienda: string): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'object' || v === null || Array.isArray(v) || Object.values(v).some((x) => typeof x !== 'string' || !x.trim()))
    error('"controlPositivo" debe ser un objeto { "dominio": "handle" }');
  const host = new URL(urlTienda).host.replace(/^www\./, '');
  const par = Object.entries(v as Record<string, string>).find(([k]) => k.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '') === host);
  return par ? normalizarHandle(par[1]) : undefined;
}

/** Acepta "mi-producto", "/products/mi-producto" o una URL completa. */
export function normalizarHandle(p: string): string {
  const m = p.match(/\/products\/([^/?#]+)/);
  return decodeURIComponent((m ? m[1] : p).trim());
}
