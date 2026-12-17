import { BloqueoDetectado, type CarritoShopify, type Sesion } from './sesion.ts';

/**
 * Lógica común para "agregar al carrito", usada por el control positivo y por
 * las revisiones. Así el control positivo prueba exactamente el mismo detector
 * de botón y la misma confirmación con /cart.js.
 */

export const SELECTOR_BOTON_AGREGAR =
  'form[action*="/cart/add"] button[type="submit"], form[action*="/cart/add"] input[type="submit"], form[action*="/cart/add"] button[name="add"]';

export interface IntentoAgregar {
  /** Línea del carrito con alguna de las variantes buscadas, si entró. */
  linea?: CarritoShopify['items'][number];
  /** Por qué no se agregó (sin botón, deshabilitado o la tienda no lo agregó). */
  noAgregado?: string;
  textoBoton: string;
  pasos: string[];
}

/** Busca el botón visible de agregar, lo pulsa y revisa /cart.js. La página del producto ya debe estar abierta. */
export async function intentarAgregar(sesion: Sesion, variantes: Set<number>): Promise<IntentoAgregar> {
  const pasos: string[] = [];
  const boton = sesion.pagina.locator(SELECTOR_BOTON_AGREGAR).filter({ visible: true }).first();
  let noAgregado: string | undefined;
  let textoBoton = 'Agregar al carrito';
  if ((await boton.count()) === 0) {
    noAgregado = 'no hay botón visible para agregar al carrito';
    pasos.push('Buscar el botón para agregar al carrito: no aparece.');
  } else {
    textoBoton = ((await boton.innerText().catch(() => '')) || (await boton.getAttribute('value')) || textoBoton).replace(/\s+/g, ' ').trim();
    if (await boton.isDisabled()) {
      noAgregado = `el botón "${textoBoton}" está deshabilitado`;
      pasos.push(`Ver el botón "${textoBoton}": está deshabilitado.`);
    } else {
      await sesion.clic(boton);
      pasos.push(`Pulsar el botón "${textoBoton}".`);
    }
  }
  const linea = noAgregado ? undefined : (await sesion.carrito()).items.find((i) => variantes.has(i.variant_id));
  if (!noAgregado && !linea) {
    noAgregado = `al pulsar "${textoBoton}" la tienda no lo agregó al carrito`;
    pasos.push('Revisar el carrito: el producto no está.');
  }
  return { linea, noAgregado, textoBoton, pasos };
}

/**
 * Abre /cart, espera a ver el nombre del producto y toma la captura.
 * Devuelve la captura y la URL del carrito, o el motivo del fallo.
 */
export async function capturarCarrito(sesion: Sesion, titulo: string): Promise<{ captura?: Buffer; urlCarrito?: string; fallo?: string }> {
  try {
    const urlCarrito = (await sesion.ir('/cart')).urlFinal;
    await sesion.pagina
      .getByText(titulo, { exact: false })
      // Algunos temas repiten el nombre en un carrito lateral oculto: vale la primera coincidencia visible.
      .filter({ visible: true })
      .first()
      .waitFor({ state: 'visible', timeout: 5000 })
      .catch(() => {
        throw new Error('el nombre del producto no aparece en la página del carrito');
      });
    return { captura: await sesion.captura(), urlCarrito };
  } catch (e) {
    if (e instanceof BloqueoDetectado) throw e;
    return { fallo: ((e as Error)?.message ?? String(e)).split('\n')[0] };
  }
}
