import { productosInternos } from './productos-internos.ts';
import { promesas } from './promesas.ts';
import type { Revision } from './tipos.ts';

/**
 * Revisiones disponibles. Pendientes de aprobación para agregarse:
 * búsquedas, variantes sin opción elegida, precio producto vs. carrito,
 * promesas de envío/descuento vs. políticas y carrito.
 */
export const REVISIONES: Revision<any>[] = [productosInternos, promesas];

export function buscarRevisiones(ids?: string[]): Revision<any>[] {
  // Por defecto solo la revisión 1; las demás se piden con --revision <id>.
  if (!ids || ids.length === 0) return [productosInternos];
  return ids.map((id) => {
    const r = REVISIONES.find((x) => x.id === id);
    if (!r) throw new Error(`Revisión desconocida "${id}". Disponibles: ${REVISIONES.map((x) => x.id).join(', ')}`);
    return r;
  });
}
