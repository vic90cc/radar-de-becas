import { normalizarHandle } from '../config.ts';
import { dinero } from '../formato.ts';
import type { Sesion } from '../sesion.ts';
import type { Revision } from './tipos.ts';

/**
 * Revisión 1: productos internos (regalo, bonificación, tester, muestra,
 * prueba) o de $0/$1 que están publicados en la tienda.
 *
 * 1. preparar(): reúne candidatos en /products.json (paginado) y en el
 *    buscador de la tienda con cada palabra clave, más los productos de la
 *    configuración. Descarta coincidencias falsas sin abrir la página.
 * 2. ejecutar(): en cada dispositivo abre cada candidato, anota la URL final
 *    tras redirecciones y el precio visible, y prueba agregarlo al carrito.
 *    Clasifica en "comprable", "visible pero no comprable" o "descartado".
 *    "Comprable" exige captura del carrito con el producto dentro.
 */

interface Variante { id: number; title: string; price: number; available: boolean }
interface Candidato {
  /** Handle canónico (tras redirecciones de /products/<handle>.js). */
  handle: string;
  /** Handle tal como se encontró; es el que se abre, para ver redirecciones reales. */
  handleAbrir: string;
  titulo: string;
  variantes: Variante[];
  motivos: string[];
  origenes: string[];
  /** Término con el que apareció en el buscador, si apareció. */
  terminoBusqueda?: string;
}

interface ProductoCrudo {
  title: string;
  handle: string;
  tags?: string[] | string;
  product_type?: string;
  type?: string;
  variants: { id: number; title: string; price: number | string; available?: boolean }[];
}

export interface Preparado {
  candidatos: Candidato[];
  moneda: string;
}

// ---------- Coincidencias de palabras ----------

export const normalizar = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
const escaparRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function regexPalabra(palabra: string) {
  return new RegExp(`(^|[^A-Z0-9])${escaparRegex(normalizar(palabra))}(S|ES)?(?=[^A-Z0-9]|$)`);
}
function quitarExclusiones(texto: string, exclusiones: string[]) {
  return exclusiones.reduce(
    (t, e) => t.replace(new RegExp(normalizar(e).split(/[\s-]+/).map(escaparRegex).join('[\\s-]+'), 'g'), ' '),
    texto,
  );
}

/**
 * Busca palabras clave en título, handle, tipo y etiquetas.
 * Devuelve las coincidencias válidas y las que solo aparecían dentro de una exclusión.
 */
export function buscarPalabras(p: ProductoCrudo, palabras: string[], exclusiones: string[]) {
  const etiquetas = Array.isArray(p.tags) ? p.tags.join(', ') : (p.tags ?? '');
  const campos: [string, string][] = [
    ['título', p.title],
    ['handle', p.handle.replace(/-/g, ' ')],
    ['tipo', p.product_type ?? p.type ?? ''],
    ['etiquetas', etiquetas],
  ];
  const validas: string[] = [];
  const excluidas: string[] = [];
  for (const palabra of palabras) {
    const re = regexPalabra(palabra);
    const campo = campos.find(([, t]) => re.test(quitarExclusiones(normalizar(t), exclusiones)));
    if (campo) validas.push(`palabra "${palabra}" en ${campo[0]}`);
    else if (campos.some(([, t]) => re.test(normalizar(t)))) excluidas.push(palabra);
  }
  return { validas, excluidas };
}

const centavos = (p: number | string) => (typeof p === 'string' ? Math.round(parseFloat(p) * 100) : p);

function aVariantes(p: ProductoCrudo): Variante[] {
  return p.variants.map((v) => ({ id: v.id, title: v.title, price: centavos(v.price), available: v.available ?? true }));
}

// ---------- Revisión ----------

export const productosInternos: Revision<Preparado> = {
  id: 'productos-internos',
  nombre: 'Productos internos o de $0/$1 publicados en la tienda',

  async preparar(sesion, h) {
    const moneda = (await sesion.carrito()).currency || 'MXN';
    const umbral = Math.round(h.config.umbralPrecio * 100);
    const porHandle = new Map<string, Candidato>();
    /** Handles (canónicos y tal como se encontraron) ya descartados, para no repetir consultas ni registros. */
    const descartados = new Set<string>();

    /** Evalúa un producto; si es sospechoso lo agrega o fusiona, si no lo descarta. */
    const evaluar = (p: ProductoCrudo, handleAbrir: string, origen: string, termino?: string) => {
      if (descartados.has(p.handle)) {
        descartados.add(handleAbrir);
        return;
      }
      const variantes = aVariantes(p);
      const minimo = Math.min(...variantes.map((v) => v.price));
      const { validas, excluidas } = buscarPalabras(p, h.config.palabrasClave, h.config.exclusiones);
      const motivos = [...validas, ...(minimo <= umbral ? [`precio de ${dinero(minimo, moneda)}`] : [])];

      const existente = porHandle.get(p.handle);
      if (existente) {
        if (!existente.origenes.includes(origen)) existente.origenes.push(origen);
        existente.terminoBusqueda ??= termino;
        return;
      }
      if (motivos.length === 0) {
        descartados.add(p.handle).add(handleAbrir);
        h.clasificar({
          handle: p.handle,
          producto: p.title,
          clasificacion: 'descartado',
          url: sesion.url(`/products/${handleAbrir}`),
          motivo: excluidas.length
            ? `"${excluidas.join('", "')}" solo aparece dentro de una frase excluida (${h.config.exclusiones.join(', ')}); precio desde ${dinero(minimo, moneda)}. Encontrado en ${origen}.`
            : `No tiene palabras clave en título, handle, tipo ni etiquetas y su precio desde ${dinero(minimo, moneda)} supera el umbral. Encontrado en ${origen}.`,
        });
        return;
      }
      porHandle.set(p.handle, { handle: p.handle, handleAbrir, titulo: p.title, variantes, motivos, origenes: [origen], terminoBusqueda: termino });
    };

    // 1a. Catálogo público.
    let enCatalogo = 0;
    for (let pagina = 1; pagina <= h.config.paginasCatalogo; pagina++) {
      const { estado, datos } = await sesion.json<{ products: ProductoCrudo[] }>(`/products.json?limit=250&page=${pagina}`);
      const lista = datos?.products ?? [];
      if (estado !== 200) h.log(`/products.json página ${pagina} respondió HTTP ${estado}; se sigue con el buscador.`);
      for (const p of lista) evaluar(p, p.handle, 'catálogo (/products.json)');
      enCatalogo += lista.length;
      if (lista.length < 250) break;
    }
    h.log(`Catálogo: ${enCatalogo} productos leídos; ${porHandle.size} candidatos.`);

    // 1b. Buscador de la tienda, una búsqueda por palabra.
    const porConfirmar: { handle: string; origen: string; termino?: string }[] = [];
    for (const palabra of h.config.palabrasClave) {
      const ruta = `/search?q=${encodeURIComponent(palabra)}&type=product`;
      const { urlFinal } = await sesion.ir(ruta);
      const encontrados = await handlesEnPagina(sesion, urlFinal);
      h.log(`Buscador "${palabra}": ${encontrados.length} producto(s).`);
      for (const handle of encontrados) porConfirmar.push({ handle, origen: `buscador "${palabra}"`, termino: palabra });
    }
    for (const handle of h.config.productos) porConfirmar.push({ handle, origen: 'configuración' });

    // 1c. Confirmar con /products/<handle>.js lo que no vino del catálogo.
    for (const { handle, origen, termino } of porConfirmar) {
      const yaEsta = porHandle.get(handle) ?? [...porHandle.values()].find((c) => c.handleAbrir === handle);
      if (yaEsta) {
        if (!yaEsta.origenes.includes(origen)) yaEsta.origenes.push(origen);
        yaEsta.terminoBusqueda ??= termino;
        continue;
      }
      if (descartados.has(handle)) continue;
      const { estado, datos } = await sesion.json<ProductoCrudo>(`/products/${encodeURIComponent(handle)}.js`);
      if (estado !== 200 || !datos?.variants?.length) {
        descartados.add(handle);
        h.clasificar({
          handle,
          producto: handle,
          clasificacion: 'descartado',
          url: sesion.url(`/products/${handle}`),
          motivo: `El producto no existe o no es público (/products/${handle}.js respondió HTTP ${estado}). Encontrado en ${origen}.`,
        });
        continue;
      }
      if (datos.handle !== handle) h.log(`"${handle}" redirige al producto "${datos.handle}".`);
      evaluar(datos, handle, origen, termino);
    }

    const candidatos = [...porHandle.values()];
    h.log(`Candidatos a abrir: ${candidatos.length} (${candidatos.map((c) => c.handle).join(', ') || 'ninguno'}).`);
    return { candidatos, moneda };
  },

  async ejecutar({ sesion, config, preparado, registrar, clasificar, log }) {
    const umbral = Math.round(config.umbralPrecio * 100);
    const { moneda } = preparado;

    for (const c of preparado.candidatos) {
      // Se prueba la variante más barata que esté disponible (o la más barata, si ninguna lo está).
      const ordenadas = [...c.variantes].sort((a, b) => Number(b.available) - Number(a.available) || a.price - b.price);
      const v = ordenadas[0];
      const nombre = c.variantes.length > 1 ? `${c.titulo} (${v.title})` : c.titulo;
      const ruta = `/products/${encodeURIComponent(c.handleAbrir)}${c.variantes.length > 1 ? `?variant=${v.id}` : ''}`;
      const url = sesion.url(ruta);
      const origen = `Encontrado en: ${c.origenes.join(', ')}. Motivo: ${c.motivos.join('; ')}.`;
      const base = { handle: c.handle, producto: nombre, dispositivo: sesion.dispositivo, url };

      const { estado, urlFinal } = await sesion.ir(ruta);
      if (estado >= 400) {
        clasificar({ ...base, urlFinal, clasificacion: 'descartado', motivo: `La página respondió HTTP ${estado}.` });
        continue;
      }
      if (!new URL(urlFinal).pathname.includes('/products/')) {
        clasificar({ ...base, urlFinal, clasificacion: 'descartado', motivo: `La página redirige fuera del producto, a ${urlFinal}.` });
        continue;
      }

      const precio = await sesion.precioVisible();
      const capturaProducto = { tipo: 'producto' as const, descripcion: `Página del producto en ${sesion.dispositivo}`, buffer: await sesion.captura() };
      const pasos = [
        ...(c.terminoBusqueda ? [`Buscar "${c.terminoBusqueda}" en el buscador de la tienda (${sesion.url(`/search?q=${encodeURIComponent(c.terminoBusqueda)}&type=product`)}).`] : []),
        `Abrir ${url} en ${sesion.dispositivo}.`,
        ...(urlFinal !== url ? [`La tienda redirige a ${urlFinal}.`] : []),
        ...(c.variantes.length > 1 ? [`Confirmar que está seleccionada la variante "${v.title}".`] : []),
        precio ? `Revisar el precio mostrado: ${precio}.` : 'Revisar el precio: la página no muestra ningún precio.',
      ];

      const noComprable = async (motivo: string, paso: string) => {
        const id = await registrar({
          revision: this.id,
          titulo: `Visible pero no comprable: ${nombre}`,
          severidad: 'baja',
          clasificacion: 'visible pero no comprable',
          dispositivo: sesion.dispositivo,
          url,
          urlFinal,
          origen,
          precioVisible: precio,
          pasos: [...pasos, paso],
          esperado: 'Un producto interno (regalo, bonificación, tester, muestra o prueba) o de $0/$1 no debería estar publicado en la tienda.',
          actual: `La página es pública (${urlFinal}) y ${precio ? `muestra el precio ${precio}` : 'no muestra precio'}, pero no se puede agregar al carrito: ${motivo}.`,
          capturas: [capturaProducto],
        });
        clasificar({ ...base, urlFinal, clasificacion: 'visible pero no comprable', motivo, hallazgo: id });
      };

      const boton = sesion.pagina
        .locator('form[action*="/cart/add"] button[type="submit"], form[action*="/cart/add"] input[type="submit"], form[action*="/cart/add"] button[name="add"]')
        .filter({ visible: true })
        .first();
      if ((await boton.count()) === 0) {
        await noComprable('no hay botón visible para agregar al carrito', 'Buscar el botón para agregar al carrito: no aparece.');
        continue;
      }
      const textoBoton = ((await boton.innerText().catch(() => '')) || (await boton.getAttribute('value')) || 'Agregar al carrito').trim();
      if (await boton.isDisabled()) {
        await noComprable(`el botón "${textoBoton}" está deshabilitado`, `Ver el botón "${textoBoton}": está deshabilitado.`);
        continue;
      }

      await sesion.clic(boton);
      const ids = new Set(c.variantes.map((x) => x.id));
      const linea = (await sesion.carrito()).items.find((i) => ids.has(i.variant_id));
      if (!linea) {
        await noComprable(`al pulsar "${textoBoton}" la tienda no lo agregó al carrito`, `Pulsar "${textoBoton}": el carrito sigue sin el producto.`);
        await sesion.vaciarCarrito();
        continue;
      }

      // Comprable: solo se reporta con captura del carrito que muestre el producto.
      let capturaCarrito: Buffer | undefined;
      let urlCarrito = sesion.url('/cart');
      try {
        urlCarrito = (await sesion.ir('/cart')).urlFinal;
        await sesion.pagina.getByText(c.titulo, { exact: false }).first().waitFor({ state: 'visible', timeout: 5000 });
        capturaCarrito = await sesion.captura();
      } catch (e) {
        if ((e as Error).name === 'BloqueoDetectado') throw e;
      }
      if (!capturaCarrito) {
        log(`"${nombre}" entró al carrito según /cart.js, pero no se pudo capturar el carrito mostrándolo; NO se reporta como comprable. Revisar a mano.`);
        clasificar({ ...base, urlFinal, clasificacion: 'descartado', motivo: 'Entró al carrito según /cart.js, pero sin captura del carrito no se puede reportar como comprable. Revisar a mano.' });
        await sesion.vaciarCarrito();
        continue;
      }

      const bajo = linea.price <= umbral;
      const id = await registrar({
        revision: this.id,
        titulo: `Comprable: ${nombre}`,
        severidad: bajo ? (linea.price === 0 ? 'crítica' : 'alta') : 'media',
        clasificacion: 'comprable',
        dispositivo: sesion.dispositivo,
        url,
        urlFinal,
        origen,
        precioVisible: precio,
        pasos: [...pasos, `Pulsar el botón "${textoBoton}".`, `Abrir el carrito (${urlCarrito}): el producto aparece a ${dinero(linea.price, moneda)}.`],
        esperado: 'Un producto interno (regalo, bonificación, tester, muestra o prueba) o de $0/$1 no debería poder comprarse desde la tienda pública.',
        actual: `Se agregó al carrito "${nombre}" con precio unitario de ${dinero(linea.price, moneda)} (total de la línea: ${dinero(linea.final_line_price, moneda)}). Precio visible en la página: ${precio ?? 'no se muestra'}.`,
        capturas: [capturaProducto, { tipo: 'carrito', descripcion: `Carrito en ${sesion.dispositivo} con el producto agregado`, buffer: capturaCarrito }],
      });
      clasificar({ ...base, urlFinal, clasificacion: 'comprable', motivo: `Se agregó al carrito a ${dinero(linea.price, moneda)}.`, hallazgo: id });

      if (!(await sesion.vaciarCarrito())) log(`Aviso: el carrito no quedó vacío después de probar "${nombre}".`);
    }
  },
};

/** Handles de producto enlazados en la página de resultados (o el producto, si el buscador redirigió a uno). */
async function handlesEnPagina(sesion: Sesion, urlFinal: string): Promise<string[]> {
  const ruta = new URL(urlFinal).pathname;
  if (ruta.includes('/products/')) return [normalizarHandle(ruta)];
  const zona = (await sesion.pagina.locator('main').count()) ? sesion.pagina.locator('main') : sesion.pagina.locator('body');
  const hrefs = await zona.locator('a[href*="/products/"]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
  const base = sesion.base.host;
  return [...new Set(hrefs.filter((h) => new URL(h).host === base).map(normalizarHandle))];
}

