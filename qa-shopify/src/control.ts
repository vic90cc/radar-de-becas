import { capturarCarrito, intentarAgregar } from './agregar.ts';
import type { Configuracion } from './config.ts';
import { dinero } from './formato.ts';
import { buscarPalabras } from './revisiones/productos-internos.ts';
import { BloqueoDetectado, type Sesion } from './sesion.ts';
import type { ControlPositivo, Dispositivo, TipoCaptura } from './tipos.ts';

/**
 * Control positivo: antes de revisar, se agrega al carrito un producto normal
 * y disponible con la MISMA lógica que usan las revisiones, se confirma con
 * /cart.js, se toma captura del carrito y se vacía. Si falla, la herramienta
 * no puede distinguir "no se puede comprar" de "la herramienta no sabe
 * comprar en esta tienda", así que la cobertura queda incompleta y nunca se
 * reporta "0 comprables".
 */

export interface ProductoControl {
  handle: string;
  titulo: string;
  varianteId: number;
  varianteTitulo: string;
  /** Todas las variantes del producto: cualquiera en el carrito cuenta. */
  variantes: number[];
  precio: number;
  multiples: boolean;
  origen: string;
}

interface ProductoJson {
  handle: string;
  title: string;
  tags?: string[] | string;
  product_type?: string;
  type?: string;
  variants: { id: number; title: string; price: number | string; available?: boolean }[];
}

const centavos = (p: number | string) => (typeof p === 'string' ? Math.round(parseFloat(p) * 100) : p);
const mensaje = (e: unknown) => ((e as Error)?.message ?? String(e)).split('\n')[0];

function aControl(p: ProductoJson, origen: string): ProductoControl | undefined {
  const disponibles = p.variants.filter((v) => v.available !== false);
  if (!disponibles.length) return undefined;
  const v = disponibles[0];
  return {
    handle: p.handle,
    titulo: p.title,
    varianteId: v.id,
    varianteTitulo: v.title,
    variantes: p.variants.map((x) => x.id),
    precio: centavos(v.price),
    multiples: p.variants.length > 1,
    origen,
  };
}

/**
 * Elige el producto del control: el indicado en la configuración para esta
 * tienda o, si no hay, el primero del catálogo que esté disponible, no tenga
 * palabras clave y cueste más que el umbral.
 */
export async function elegirProductoControl(sesion: Sesion, config: Configuracion): Promise<{ producto?: ProductoControl; motivo?: string }> {
  try {
    if (config.controlPositivo) {
      const h = config.controlPositivo;
      const r = await sesion.json<ProductoJson>(`/products/${encodeURIComponent(h)}.js`);
      if (r.estado !== 200 || !r.datos?.variants?.length) return { motivo: `El producto de control indicado en la configuración ("${h}") no se pudo leer (/products/${h}.js respondió HTTP ${r.estado}).` };
      const p = aControl(r.datos, 'configuración');
      return p ? { producto: p } : { motivo: `El producto de control indicado en la configuración ("${h}") no tiene variantes disponibles.` };
    }
    const umbral = Math.round(config.umbralPrecio * 100);
    const r = await sesion.json<{ products: ProductoJson[] }>('/products.json?limit=250&page=1');
    if (r.estado !== 200 || !Array.isArray(r.datos?.products))
      return { motivo: `No se pudo elegir un producto de control: /products.json respondió HTTP ${r.estado}. Indica uno en "controlPositivo".` };
    for (const p of r.datos!.products) {
      if (!p?.variants?.length) continue;
      if (buscarPalabras(p, config.palabrasClave, config.exclusiones).validas.length) continue;
      const c = aControl(p, 'catálogo (/products.json)');
      if (c && c.precio > umbral) return { producto: c };
    }
    return { motivo: 'No se encontró en la primera página del catálogo un producto normal y disponible para el control. Indica uno en "controlPositivo".' };
  } catch (e) {
    if (e instanceof BloqueoDetectado) throw e;
    return { motivo: `No se pudo elegir un producto de control: ${mensaje(e)}.` };
  }
}

type GuardarCaptura = (b: Buffer, nombre: string, t: TipoCaptura, d: Dispositivo) => Promise<string>;

/** Corre el control en un dispositivo. No vacía el carrito: lo hace quien llama. */
export async function correrControl(sesion: Sesion, p: ProductoControl, moneda: string, guardarCaptura: GuardarCaptura): Promise<ControlPositivo> {
  const d = sesion.dispositivo;
  const ruta = `/products/${encodeURIComponent(p.handle)}${p.multiples ? `?variant=${p.varianteId}` : ''}`;
  const nombre = p.multiples ? `${p.titulo} (${p.varianteTitulo})` : p.titulo;
  const res: ControlPositivo = { dispositivo: d, ok: false, handle: p.handle, producto: nombre, url: sesion.url(ruta), motivo: '', capturas: [], pasos: [] };
  const falla = (m: string) => Object.assign(res, { ok: false, motivo: m });

  try {
    const { estado, urlFinal } = await sesion.ir(ruta);
    res.urlFinal = urlFinal;
    res.pasos.push(`Abrir ${res.url}.`);
    if (estado >= 400) return falla(`La página del producto de control respondió HTTP ${estado}.`);
    res.capturas.push({ tipo: 'control', dispositivo: d, descripcion: `Producto de control en ${d}`, archivo: await guardarCaptura(await sesion.captura(), `control-${p.handle}`, 'control', d) });

    const intento = await intentarAgregar(sesion, new Set(p.variantes));
    res.pasos.push(...intento.pasos);
    if (!intento.linea) return falla(`No se pudo agregar el producto de control "${nombre}": ${intento.noAgregado}.`);
    res.precioCarrito = intento.linea.price;
    res.pasos.push(`Confirmar en /cart.js: está "${intento.linea.product_title}" a ${dinero(intento.linea.price, moneda)}.`);

    const cc = await capturarCarrito(sesion, p.titulo);
    if (!cc.captura) return falla(`El producto de control entró al carrito según /cart.js, pero falló la captura del carrito (${cc.fallo}).`);
    res.capturas.push({ tipo: 'carrito', dispositivo: d, descripcion: `Carrito en ${d} con el producto de control`, archivo: await guardarCaptura(cc.captura, `control-${p.handle}`, 'carrito', d) });
    res.pasos.push(`Abrir el carrito (${cc.urlCarrito}) y tomar captura.`);
    return Object.assign(res, { ok: true, motivo: `"${nombre}" se agregó al carrito a ${dinero(intento.linea.price, moneda)} (confirmado con /cart.js y captura del carrito).` });
  } catch (e) {
    if (e instanceof BloqueoDetectado) throw e;
    return falla(`Error durante el control positivo: ${mensaje(e)}.`);
  }
}
