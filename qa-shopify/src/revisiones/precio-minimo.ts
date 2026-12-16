import { dinero } from '../formato.ts';
import type { Revision } from './tipos.ts';

interface ProductoShopify {
  title: string;
  handle: string;
  variants: { id: number; title: string; price: number; available: boolean }[];
}

/**
 * Revisión 1: productos con precio de $0 o $1 (o el umbral configurado)
 * que una persona puede agregar al carrito desde la página del producto.
 *
 * Para cada producto se lee /products/<handle>.js, se eligen las variantes
 * disponibles con precio <= umbral y, por cada una, se abre la página con
 * ?variant=<id>, se pulsa el botón de agregar del formulario /cart/add y se
 * comprueba en /cart.js si esa variante entró al carrito. El carrito se vacía
 * después de cada intento.
 */
export const precioMinimo: Revision = {
  id: 'precio-minimo',
  nombre: 'Productos de $0 o $1 que se pueden agregar al carrito',

  async ejecutar({ sesion, config, productos, registrar, log }) {
    const umbral = Math.round(config.umbralPrecio * 100);
    const moneda = (await sesion.carrito()).currency || 'MXN';

    for (const handle of productos) {
      const { estado, datos: producto } = await sesion.json<ProductoShopify>(`/products/${encodeURIComponent(handle)}.js`);
      if (!producto) {
        log(`No se pudo leer el producto "${handle}" (HTTP ${estado}); se omite.`);
        continue;
      }

      const baratas = producto.variants.filter((v) => v.price <= umbral);
      for (const v of baratas) {
        const nombre = producto.variants.length > 1 ? `${producto.title} (${v.title})` : producto.title;
        if (!v.available) {
          log(`"${nombre}" cuesta ${dinero(v.price, moneda)} pero está agotado; no aplica.`);
          continue;
        }

        const ruta = `/products/${encodeURIComponent(handle)}?variant=${v.id}`;
        await sesion.ir(ruta);
        const p = sesion.pagina;

        const boton = p
          .locator('form[action*="/cart/add"] button[type="submit"], form[action*="/cart/add"] input[type="submit"], form[action*="/cart/add"] button[name="add"]')
          .filter({ visible: true })
          .first();
        if ((await boton.count()) === 0) {
          log(`"${nombre}": no hay botón visible para agregar al carrito.`);
          continue;
        }
        if (await boton.isDisabled()) {
          log(`"${nombre}": el botón para agregar está deshabilitado (correcto).`);
          continue;
        }
        const textoBoton = ((await boton.innerText().catch(() => '')) || (await boton.getAttribute('value')) || 'Agregar al carrito').trim();

        await sesion.clic(boton);
        const carrito = await sesion.carrito();
        const linea = carrito.items.find((i) => i.variant_id === v.id);

        if (linea) {
          await sesion.ir('/cart');
          const capturaBuffer = await sesion.captura();
          const precio = dinero(v.price, moneda);
          await registrar({
            revision: this.id,
            titulo: `Producto de ${precio} se puede agregar al carrito: ${nombre}`,
            severidad: v.price === 0 ? 'crítica' : 'alta',
            dispositivo: sesion.dispositivo,
            url: sesion.url(ruta),
            pasos: [
              `Abrir ${sesion.url(ruta)} en ${sesion.dispositivo}.`,
              ...(producto.variants.length > 1 ? [`Confirmar que está seleccionada la variante "${v.title}".`] : []),
              `Pulsar el botón "${textoBoton}".`,
              `Abrir el carrito (${sesion.url('/cart')}).`,
            ],
            esperado:
              `Un producto con precio de ${precio} no debería poder agregarse al carrito, ` +
              `salvo que sea un regalo o muestra intencional; en ese caso debería estar oculto o limitado.`,
            actual:
              `El carrito acepta "${nombre}" con precio unitario de ${dinero(linea.price, moneda)} ` +
              `(total de la línea: ${dinero(linea.final_line_price, moneda)}).`,
            capturaBuffer,
          });
        } else {
          log(`"${nombre}" (${dinero(v.price, moneda)}): el clic no lo agregó al carrito (correcto).`);
        }

        if (!(await sesion.vaciarCarrito())) log(`Aviso: el carrito no quedó vacío después de probar "${nombre}".`);
      }
    }
  },
};
