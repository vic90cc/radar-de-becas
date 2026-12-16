import { precioMinimo } from './precio-minimo.ts';
import type { Revision } from './tipos.ts';

/**
 * Revisiones disponibles. Pendientes de aprobación para agregarse:
 * búsquedas, variantes sin opción elegida, precio producto vs. carrito,
 * promesas de envío/descuento vs. políticas y carrito.
 */
export const REVISIONES: Revision[] = [precioMinimo];

export function buscarRevisiones(ids?: string[]): Revision[] {
  if (!ids || ids.length === 0) return REVISIONES;
  return ids.map((id) => {
    const r = REVISIONES.find((x) => x.id === id);
    if (!r) throw new Error(`Revisión desconocida "${id}". Disponibles: ${REVISIONES.map((x) => x.id).join(', ')}`);
    return r;
  });
}
