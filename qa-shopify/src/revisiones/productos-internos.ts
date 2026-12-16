import { normalizarHandle } from '../config.ts';
import { dinero } from '../formato.ts';
import { BloqueoDetectado, type Sesion } from '../sesion.ts';
import type { Captura, Clasificacion, Dispositivo, Severidad, TipoCaptura } from '../tipos.ts';
import type { Revision } from './tipos.ts';

/**
 * Revisión 1: productos internos (regalo, bonificación, tester, muestra,
 * prueba) o de $0/$1 publicados en la tienda.
 *
 * preparar(): reúne candidatos en /products.json y en el buscador (si una
 *   fuente falla, la cobertura queda incompleta), descarta falsos positivos
 *   y se queda con un máximo de 20, priorizando los de precio bajo.
 * ejecutar(): en cada dispositivo abre cada candidato, guarda URL final,
 *   precio visible y capturas, y prueba agregarlo al carrito.
 * finalizar(): une móvil y escritorio en un solo hallazgo por producto.
 *
 * Clasificación:
 *   comprable                  entró al carrito y hay captura del carrito.
 *   visible pero no comprable  página pública, pero no se puede agregar.
 *   revisar a mano             solo coincide la palabra y cuesta más del umbral;
 *                              captura fallida; error; o resultado dudoso.
 *   descartado                 falso positivo, no es interno ni barato, 404 o
 *                              redirige fuera del producto.
 */

interface Variante { id: number; title: string; price: number; available: boolean }
interface Candidato {
  /** Handle canónico (tras redirecciones de /products/<handle>.js). */
  handle: string;
  /** Handle tal como se encontró; es el que se abre, para ver redirecciones reales. */
  handleAbrir: string;
  titulo: string;
  variantes: Variante[];
  /** Motivos por palabra clave. */
  palabras: string[];
  /** Precio más bajo, en centavos. */
  minimo: number;
  origenes: string[];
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

/** Resultado de un producto en un dispositivo. */
interface ResultadoDispositivo {
  dispositivo: Dispositivo;
  clasificacion: Clasificacion;
  motivo: string;
  error?: boolean;
  variante: Variante;
  url: string;
  urlFinal?: string;
  precioVisible: string | null;
  capturas: Captura[];
  /** Pasos después de "Abrir la URL". */
  pasos: string[];
  agregado?: { price: number; final_line_price: number };
}

/** Producto que necesita revisión manual sin haberse abierto (falló su consulta). */
interface Manual { handle: string; url: string; motivo: string; origen: string }

export interface Preparado {
  candidatos: Candidato[];
  manuales: Manual[];
  moneda: string;
  umbral: number;
  resultados: Map<string, ResultadoDispositivo[]>;
}

type GuardarCaptura = (b: Buffer, nombre: string, t: TipoCaptura, d: Dispositivo) => Promise<string>;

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
const aVariantes = (p: ProductoCrudo): Variante[] =>
  p.variants.map((v) => ({ id: v.id, title: v.title, price: centavos(v.price), available: v.available ?? true }));

const esBarato = (c: Candidato, umbral: number) => c.minimo <= umbral;

/** Variante a probar: la más barata disponible dentro del umbral; si no hay, la más barata; si es solo por palabra, la más barata disponible. */
function elegirVariante(c: Candidato, umbral: number): Variante {
  const orden = [...c.variantes].sort((a, b) => a.price - b.price);
  if (esBarato(c, umbral)) return orden.find((v) => v.available && v.price <= umbral) ?? orden[0];
  return orden.find((v) => v.available) ?? orden[0];
}

const textoDispositivos = (d: Dispositivo[]) => (d.length === 2 ? 'móvil y escritorio' : (d[0] ?? 'ningún dispositivo'));
const mensaje = (e: unknown) => ((e as Error)?.message ?? String(e)).split('\n')[0];

const TITULO: Record<Exclude<Clasificacion, 'descartado'>, string> = {
  comprable: 'Comprable',
  'visible pero no comprable': 'Visible pero no comprable',
  'revisar a mano': 'Revisar a mano',
};
const ESPERADO: Record<Exclude<Clasificacion, 'descartado'>, string> = {
  comprable: 'Un producto interno (regalo, bonificación, tester, muestra o prueba) o de $0/$1 no debería poder comprarse desde la tienda pública.',
  'visible pero no comprable': 'Un producto interno o de $0/$1 no debería estar publicado en la tienda.',
  'revisar a mano': 'Una persona debe confirmar si este producto es interno o de $0/$1; la herramienta no puede decidirlo con certeza.',
};

// ---------- Revisión ----------

export const productosInternos: Revision<Preparado> = {
  id: 'productos-internos',
  nombre: 'Productos internos o de $0/$1 publicados en la tienda',

  async preparar(sesion, h) {
    const moneda = (await sesion.carrito()).currency || 'MXN';
    const umbral = Math.round(h.config.umbralPrecio * 100);
    const porHandle = new Map<string, Candidato>();
    const descartados = new Set<string>();
    const manuales: Manual[] = [];

    const unirOrigen = (c: Candidato, origen: string, termino?: string) => {
      if (!c.origenes.includes(origen)) c.origenes.push(origen);
      c.terminoBusqueda ??= termino;
    };

    /** Evalúa un producto; si es sospechoso lo agrega o fusiona, si no lo descarta. */
    const evaluar = (p: ProductoCrudo, handleAbrir: string, origen: string, termino?: string) => {
      if (descartados.has(p.handle)) return void descartados.add(handleAbrir);
      const existente = porHandle.get(p.handle);
      if (existente) return unirOrigen(existente, origen, termino);

      const variantes = aVariantes(p);
      const minimo = Math.min(...variantes.map((v) => v.price));
      const { validas, excluidas } = buscarPalabras(p, h.config.palabrasClave, h.config.exclusiones);
      if (validas.length === 0 && minimo > umbral) {
        descartados.add(p.handle).add(handleAbrir);
        h.clasificar({
          handle: p.handle,
          producto: p.title,
          dispositivos: [],
          clasificacion: 'descartado',
          url: sesion.url(`/products/${handleAbrir}`),
          motivo: excluidas.length
            ? `"${excluidas.join('", "')}" solo aparece dentro de una frase excluida (${h.config.exclusiones.join(', ')}); precio desde ${dinero(minimo, moneda)}. Encontrado en ${origen}.`
            : `No tiene palabras clave en título, handle, tipo ni etiquetas y su precio desde ${dinero(minimo, moneda)} supera el umbral. Encontrado en ${origen}.`,
        });
        return;
      }
      porHandle.set(p.handle, { handle: p.handle, handleAbrir, titulo: p.title, variantes, palabras: validas, minimo, origenes: [origen], terminoBusqueda: termino });
    };

    // 1a. Catálogo público. Si falla, la cobertura queda incompleta y se sigue con el buscador.
    let enCatalogo = 0;
    for (let pagina = 1; pagina <= h.config.paginasCatalogo; pagina++) {
      const ruta = `/products.json?limit=250&page=${pagina}`;
      let r;
      try {
        r = await sesion.json<{ products: ProductoCrudo[] }>(ruta);
      } catch (e) {
        if (e instanceof BloqueoDetectado) throw e;
        h.error(`No se pudo leer ${ruta}: ${mensaje(e)}`);
        h.coberturaIncompleta(`El catálogo (/products.json) falló en la página ${pagina}: ${mensaje(e)}.`);
        break;
      }
      if (r.estado !== 200 || !Array.isArray(r.datos?.products)) {
        if (r.estado >= 500) h.error(`${ruta} respondió HTTP ${r.estado}.`);
        h.coberturaIncompleta(`El catálogo (/products.json) no respondió como se esperaba en la página ${pagina} (HTTP ${r.estado}).`);
        break;
      }
      const lista = r.datos!.products;
      for (const p of lista) if (p?.handle && p.variants?.length) evaluar(p, p.handle, 'catálogo (/products.json)');
      enCatalogo += lista.length;
      if (lista.length < 250) break;
      if (pagina === h.config.paginasCatalogo)
        h.coberturaIncompleta(`El catálogo tiene más de ${enCatalogo} productos; solo se leyeron ${h.config.paginasCatalogo} página(s) de 250.`);
    }
    h.log(`Catálogo: ${enCatalogo} productos leídos; ${porHandle.size} candidatos.`);

    // 1b. Buscador de la tienda, una búsqueda por palabra.
    const porConfirmar: { handle: string; origen: string; termino?: string }[] = [];
    for (const palabra of h.config.palabrasClave) {
      const ruta = `/search?q=${encodeURIComponent(palabra)}&type=product`;
      try {
        const { estado, urlFinal } = await sesion.ir(ruta);
        if (estado >= 400) {
          if (estado >= 500) h.error(`Buscador "${palabra}" respondió HTTP ${estado}.`);
          h.coberturaIncompleta(`El buscador falló para "${palabra}" (HTTP ${estado}).`);
          continue;
        }
        const encontrados = await handlesEnPagina(sesion, urlFinal);
        h.log(`Buscador "${palabra}": ${encontrados.length} producto(s).`);
        for (const handle of encontrados) porConfirmar.push({ handle, origen: `buscador "${palabra}"`, termino: palabra });
      } catch (e) {
        if (e instanceof BloqueoDetectado) throw e;
        h.error(`Buscador "${palabra}": ${mensaje(e)}`);
        h.coberturaIncompleta(`El buscador falló para "${palabra}": ${mensaje(e)}.`);
      }
    }
    for (const handle of h.config.productos) porConfirmar.push({ handle, origen: 'configuración' });

    // 1c. Confirmar con /products/<handle>.js lo que no vino del catálogo.
    for (const { handle, origen, termino } of porConfirmar) {
      const ya = porHandle.get(handle) ?? [...porHandle.values()].find((c) => c.handleAbrir === handle);
      if (ya) {
        unirOrigen(ya, origen, termino);
        continue;
      }
      if (descartados.has(handle) || manuales.some((m) => m.handle === handle)) continue;
      const url = sesion.url(`/products/${handle}`);
      let r;
      try {
        r = await sesion.json<ProductoCrudo>(`/products/${encodeURIComponent(handle)}.js`);
      } catch (e) {
        if (e instanceof BloqueoDetectado) throw e;
        h.error(`/products/${handle}.js: ${mensaje(e)}`);
        manuales.push({ handle, url, origen, motivo: `No se pudo consultar /products/${handle}.js (${mensaje(e)}).` });
        continue;
      }
      if (r.estado === 404 || r.estado === 410) {
        descartados.add(handle);
        h.clasificar({ handle, producto: handle, dispositivos: [], clasificacion: 'descartado', url, motivo: `El producto no existe o no es público (/products/${handle}.js respondió HTTP ${r.estado}). Encontrado en ${origen}.` });
        continue;
      }
      if (r.estado !== 200 || !r.datos?.variants?.length) {
        if (r.estado >= 500) h.error(`/products/${handle}.js respondió HTTP ${r.estado}.`);
        manuales.push({ handle, url, origen, motivo: `/products/${handle}.js respondió HTTP ${r.estado} sin datos de producto.` });
        continue;
      }
      if (r.datos.handle !== handle) h.log(`"${handle}" redirige al producto "${r.datos.handle}".`);
      evaluar(r.datos, handle, origen, termino);
    }

    // Prioridad: primero los de precio bajo (del más barato al más caro), luego los de solo palabra.
    const todos = [...porHandle.values()].sort(
      (a, b) => Number(esBarato(b, umbral)) - Number(esBarato(a, umbral)) || a.minimo - b.minimo,
    );
    const max = h.config.maxProductos;
    const candidatos = todos.slice(0, max);
    if (todos.length > max) {
      const fuera = todos.slice(max).map((c) => c.handle);
      h.coberturaIncompleta(`Se encontraron ${todos.length} candidatos y solo se revisaron ${max} (límite por tienda). Quedaron sin revisar: ${fuera.join(', ')}.`);
    }
    h.log(`Candidatos a abrir: ${candidatos.length} (${candidatos.map((c) => c.handle).join(', ') || 'ninguno'}).`);
    return { candidatos, manuales, moneda, umbral, resultados: new Map() };
  },

  async ejecutar({ sesion, preparado, guardarCaptura, error, log }) {
    for (const c of preparado.candidatos) {
      let r: ResultadoDispositivo;
      try {
        r = await probarEnDispositivo(sesion, c, preparado, guardarCaptura);
      } catch (e) {
        if (e instanceof BloqueoDetectado) throw e;
        error(`[${sesion.dispositivo}] ${c.handle}: ${mensaje(e)}`);
        r = {
          dispositivo: sesion.dispositivo,
          clasificacion: 'revisar a mano',
          motivo: `Error durante la prueba: ${mensaje(e)}.`,
          error: true,
          variante: elegirVariante(c, preparado.umbral),
          url: sesion.url(`/products/${c.handleAbrir}`),
          precioVisible: null,
          capturas: [],
          pasos: [],
        };
      }
      if (r.error && !r.motivo.startsWith('Error durante la prueba')) error(`[${sesion.dispositivo}] ${c.handle}: ${r.motivo}`);
      const lista = preparado.resultados.get(c.handle) ?? [];
      lista.push(r);
      preparado.resultados.set(c.handle, lista);
      try {
        if (!(await sesion.vaciarCarrito())) log(`Aviso: el carrito no quedó vacío después de probar "${c.handle}".`);
      } catch (e) {
        if (e instanceof BloqueoDetectado) throw e;
        error(`[${sesion.dispositivo}] No se pudo vaciar el carrito tras "${c.handle}": ${mensaje(e)}`);
      }
    }
  },

  async finalizar({ preparado, dispositivos: pedidos, registrar, clasificar }) {
    const { moneda } = preparado;
    const prioridad = ['comprable', 'visible pero no comprable', 'revisar a mano'] as const;

    for (const c of preparado.candidatos) {
      const res = preparado.resultados.get(c.handle) ?? [];
      if (res.length === 0) continue; // no se llegó a abrir (bloqueo); ya consta en la cobertura
      const nombre = (r: ResultadoDispositivo) => (c.variantes.length > 1 ? `${c.titulo} (${r.variante.title})` : c.titulo);

      const principal = prioridad.find((p) => res.some((r) => r.clasificacion === p));
      if (!principal) {
        clasificar({ handle: c.handle, producto: nombre(res[0]), dispositivos: res.map((r) => r.dispositivo), clasificacion: 'descartado', motivo: res[0].motivo, url: res[0].url, urlFinal: res[0].urlFinal });
        continue;
      }

      // Un solo hallazgo por producto; los demás dispositivos van como diferencias.
      const iguales = res.filter((r) => r.clasificacion === principal);
      const base = iguales[0];
      const dispositivos = iguales.map((r) => r.dispositivo);
      const diferencias = [
        ...res.filter((r) => r.clasificacion !== principal).map((r) => `En ${r.dispositivo}: ${r.clasificacion}. ${r.motivo}`),
        ...pedidos.filter((d) => !res.some((r) => r.dispositivo === d)).map((d) => `En ${d}: no se llegó a revisar.`),
        ...(iguales.some((r) => r.urlFinal !== base.urlFinal)
          ? [`La URL final cambia según el dispositivo: ${iguales.map((r) => `${r.dispositivo} → ${r.urlFinal}`).join('; ')}.`]
          : []),
      ];

      let severidad: Severidad | null = null;
      if (principal === 'comprable') severidad = base.agregado?.price === 0 ? 'crítica' : 'alta';
      else if (principal === 'visible pero no comprable') severidad = 'baja';

      const motivos = [...c.palabras, ...(esBarato(c, preparado.umbral) ? [`precio desde ${dinero(c.minimo, moneda)}`] : [])];
      const id = await registrar({
        revision: 'productos-internos',
        titulo: `${TITULO[principal]}: ${nombre(base)}`,
        severidad,
        clasificacion: principal,
        dispositivos,
        diferencias,
        url: base.url,
        urlFinal: base.urlFinal ?? base.url,
        origen: `Encontrado en: ${c.origenes.join(', ')}. Motivo: ${motivos.join('; ')}.`,
        precioVisible: base.precioVisible,
        pasos: [
          ...(c.terminoBusqueda ? [`Buscar "${c.terminoBusqueda}" en el buscador de la tienda.`] : []),
          `Abrir ${base.url} en ${textoDispositivos(dispositivos)}.`,
          ...base.pasos,
        ],
        esperado: ESPERADO[principal],
        actual: `${base.motivo} Ocurre en: ${textoDispositivos(dispositivos)}.`,
        capturas: res.flatMap((r) => r.capturas),
      });
      clasificar({
        handle: c.handle,
        producto: nombre(base),
        dispositivos,
        clasificacion: principal,
        motivo: base.motivo,
        url: base.url,
        urlFinal: base.urlFinal,
        hallazgo: id,
        error: res.some((r) => r.error),
      });
    }

    // Productos que no se pudieron consultar: revisar a mano, sin abrir.
    for (const m of preparado.manuales) {
      const id = await registrar({
        revision: 'productos-internos',
        titulo: `Revisar a mano: ${m.handle}`,
        severidad: null,
        clasificacion: 'revisar a mano',
        dispositivos: [],
        diferencias: [],
        url: m.url,
        urlFinal: m.url,
        origen: `Encontrado en: ${m.origen}.`,
        precioVisible: null,
        pasos: [`Abrir ${m.url} y revisar si el producto es interno o de $0/$1.`],
        esperado: ESPERADO['revisar a mano'],
        actual: m.motivo,
        capturas: [],
      });
      clasificar({ handle: m.handle, producto: m.handle, dispositivos: [], clasificacion: 'revisar a mano', motivo: m.motivo, url: m.url, hallazgo: id, error: true });
    }
  },
};

/** Abre un candidato en un dispositivo y lo clasifica. */
async function probarEnDispositivo(sesion: Sesion, c: Candidato, prep: Preparado, guardarCaptura: GuardarCaptura): Promise<ResultadoDispositivo> {
  const { umbral, moneda } = prep;
  const d = sesion.dispositivo;
  const v = elegirVariante(c, umbral);
  const ruta = `/products/${encodeURIComponent(c.handleAbrir)}${c.variantes.length > 1 ? `?variant=${v.id}` : ''}`;
  const url = sesion.url(ruta);
  const soloPalabra = !esBarato(c, umbral);
  const r: ResultadoDispositivo = { dispositivo: d, clasificacion: 'revisar a mano', motivo: '', variante: v, url, precioVisible: null, capturas: [], pasos: [] };
  const fin = (clasificacion: Clasificacion, motivo: string, extra: Partial<ResultadoDispositivo> = {}) => Object.assign(r, { clasificacion, motivo, ...extra });

  const { estado, urlFinal } = await sesion.ir(ruta);
  r.urlFinal = urlFinal;
  if (estado === 404 || estado === 410) return fin('descartado', `La página respondió HTTP ${estado}.`);
  if (estado >= 400) return fin('revisar a mano', `La página respondió HTTP ${estado}.`, { error: estado >= 500 });
  if (!new URL(urlFinal).pathname.includes('/products/')) return fin('descartado', `La página redirige fuera del producto, a ${urlFinal}.`);

  if (urlFinal !== url) r.pasos.push(`La tienda redirige a ${urlFinal}.`);
  if (c.variantes.length > 1) r.pasos.push(`Confirmar que está seleccionada la variante "${v.title}".`);
  r.precioVisible = await sesion.precioVisible();
  r.pasos.push(r.precioVisible ? `Revisar el precio mostrado: ${r.precioVisible}.` : 'Revisar el precio: la página no muestra ningún precio.');

  try {
    r.capturas.push({ tipo: 'producto', dispositivo: d, descripcion: `Página del producto en ${d}`, archivo: await guardarCaptura(await sesion.captura(), c.handle, 'producto', d) });
  } catch (e) {
    if (e instanceof BloqueoDetectado) throw e;
    return fin('revisar a mano', `Falló la captura de la página del producto (${mensaje(e)}).`, { error: true });
  }

  // Intento de agregar al carrito.
  const boton = sesion.pagina
    .locator('form[action*="/cart/add"] button[type="submit"], form[action*="/cart/add"] input[type="submit"], form[action*="/cart/add"] button[name="add"]')
    .filter({ visible: true })
    .first();
  let noAgregado: string | undefined;
  let textoBoton = 'Agregar al carrito';
  if ((await boton.count()) === 0) {
    noAgregado = 'no hay botón visible para agregar al carrito';
    r.pasos.push('Buscar el botón para agregar al carrito: no aparece.');
  } else {
    textoBoton = ((await boton.innerText().catch(() => '')) || (await boton.getAttribute('value')) || textoBoton).trim();
    if (await boton.isDisabled()) {
      noAgregado = `el botón "${textoBoton}" está deshabilitado`;
      r.pasos.push(`Ver el botón "${textoBoton}": está deshabilitado.`);
    } else {
      await sesion.clic(boton);
      r.pasos.push(`Pulsar el botón "${textoBoton}".`);
    }
  }

  const ids = new Set(c.variantes.map((x) => x.id));
  const linea = noAgregado ? undefined : (await sesion.carrito()).items.find((i) => ids.has(i.variant_id));
  if (!noAgregado && !linea) {
    noAgregado = `al pulsar "${textoBoton}" la tienda no lo agregó al carrito`;
    r.pasos.push('Revisar el carrito: el producto no está.');
  }

  if (linea) {
    r.agregado = { price: linea.price, final_line_price: linea.final_line_price };
    // Evidencia obligatoria: captura del carrito mostrando el producto.
    let capturaCarrito: string | undefined;
    let fallo = '';
    try {
      const urlCarrito = (await sesion.ir('/cart')).urlFinal;
      await sesion.pagina
        .getByText(c.titulo, { exact: false })
        .first()
        .waitFor({ state: 'visible', timeout: 5000 })
        .catch(() => {
          throw new Error('el nombre del producto no aparece en la página del carrito');
        });
      capturaCarrito = await guardarCaptura(await sesion.captura(), c.handle, 'carrito', d);
      r.pasos.push(`Abrir el carrito (${urlCarrito}): el producto aparece a ${dinero(linea.price, moneda)}.`);
    } catch (e) {
      if (e instanceof BloqueoDetectado) throw e;
      fallo = mensaje(e);
    }
    if (!capturaCarrito)
      return fin('revisar a mano', `Entró al carrito a ${dinero(linea.price, moneda)} según /cart.js, pero falló la captura del carrito mostrándolo (${fallo}).`, { error: true });
    r.capturas.push({ tipo: 'carrito', dispositivo: d, descripcion: `Carrito en ${d} con el producto agregado`, archivo: capturaCarrito });

    if (soloPalabra)
      return fin('revisar a mano', `Solo coincide la palabra clave y el precio (${dinero(linea.price, moneda)}) es mayor a ${dinero(umbral, moneda)}. Sí se pudo agregar al carrito.`);
    if (linea.price > umbral)
      return fin('revisar a mano', `Resultado dudoso: el catálogo indica ${dinero(v.price, moneda)}, pero en el carrito cuesta ${dinero(linea.price, moneda)}.`);
    return fin('comprable', `Se agregó al carrito con precio unitario de ${dinero(linea.price, moneda)} (total de la línea: ${dinero(linea.final_line_price, moneda)}). Precio visible en la página: ${r.precioVisible ?? 'no se muestra'}.`);
  }

  if (soloPalabra)
    return fin('revisar a mano', `Solo coincide la palabra clave y el precio (${dinero(v.price, moneda)}) es mayor a ${dinero(umbral, moneda)}. No se pudo agregar: ${noAgregado}.`);
  return fin('visible pero no comprable', `La página es pública y ${r.precioVisible ? `muestra el precio ${r.precioVisible}` : 'no muestra precio'}, pero no se puede agregar al carrito: ${noAgregado}.`);
}

/** Handles de producto enlazados en la página de resultados (o el producto, si el buscador redirigió a uno). */
async function handlesEnPagina(sesion: Sesion, urlFinal: string): Promise<string[]> {
  const ruta = new URL(urlFinal).pathname;
  if (ruta.includes('/products/')) return [normalizarHandle(ruta)];
  const zona = (await sesion.pagina.locator('main').count()) ? sesion.pagina.locator('main') : sesion.pagina.locator('body');
  const hrefs = await zona.locator('a[href*="/products/"]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
  const base = sesion.base.host;
  return [...new Set(hrefs.filter((h) => new URL(h).host === base).map(normalizarHandle))];
}
