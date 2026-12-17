import { dinero } from '../formato.ts';
import { BloqueoDetectado, type Sesion } from '../sesion.ts';
import type { Captura, Dispositivo } from '../tipos.ts';
import type { Revision } from './tipos.ts';

/**
 * Revisión 2: promesas contra precio.
 *
 * Guarda, en el inicio y en hasta 10 productos en oferta (precio anterior
 * mayor que el actual en el catálogo): banners, sellos de texto, precio
 * anterior, precio actual y descuento calculado, más el texto de las políticas
 * de envío y de promociones que la tienda enlaza.
 *
 * Compara lo que se puede comparar con reglas fijas (precio mostrado contra
 * catálogo, % del sello contra % calculado, % y monto de "envío gratis" de los
 * banners contra el catálogo y las políticas). Lo que no coincide va junto,
 * con capturas, como "revisar a mano" y sin severidad: la herramienta NO
 * decide si es una falla. Los sellos dentro de imágenes no se leen.
 */

export const MAX_OFERTAS = 10;

interface VarianteCatalogo { id: number; title: string; price: number | string; compare_at_price?: number | string | null; available?: boolean }
interface ProductoCatalogo { handle: string; title: string; variants: VarianteCatalogo[] }

export interface Oferta {
  handle: string;
  titulo: string;
  varianteId: number;
  varianteTitulo: string;
  multiples: boolean;
  /** Centavos, según /products.json. */
  precio: number;
  anterior: number;
  /** Descuento calculado con el catálogo, en % con un decimal. */
  descuento: number;
}

export interface Politica { titulo: string; url: string; estado: number; texto: string }

/** Lo que se vio en una página en un dispositivo. */
export interface LecturaPagina {
  dispositivo: Dispositivo;
  url: string;
  urlFinal?: string;
  estado?: number;
  /** Textos de banners (inicio) o de promesas cerca del producto. */
  banners: string[];
  /** Sellos de texto (no se leen los que están dentro de imágenes). */
  sellos: string[];
  /** Textos de precio tal como se ven. */
  textosPrecio: string[];
  precioAnteriorVisible?: number;
  precioActualVisible?: number;
  diferencias: string[];
  capturas: Captura[];
  error?: string;
}

export interface Preparado {
  moneda: string;
  ofertas: Oferta[];
  /** Descuentos de todo el catálogo leído (por producto, el mayor), para comparar con "hasta X%". */
  descuentosCatalogo: number[];
  productosEnOferta: number;
  politicas: Politica[];
  inicio: LecturaPagina[];
  productos: Map<string, LecturaPagina[]>;
}

const centavos = (p: number | string | null | undefined) => (p == null || p === '' ? 0 : typeof p === 'string' ? Math.round(parseFloat(p) * 100) : p);
const mensaje = (e: unknown) => ((e as Error)?.message ?? String(e)).split('\n')[0];
const redondear1 = (n: number) => Math.round(n * 10) / 10;

/** "$2,849.05", "$ 1,560", "$2.849,05" → centavos. */
export function aCentavos(texto: string): number | undefined {
  const t = texto.replace(/[^\d.,]/g, '');
  if (!/\d/.test(t)) return undefined;
  let n: number;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(t) || /^\d+,\d{1,2}$/.test(t)) n = parseFloat(t.replace(/\./g, '').replace(',', '.'));
  else n = parseFloat(t.replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : undefined;
}

export const montosEn = (texto: string) => [...texto.matchAll(/\$\s?\d[\d.,]*/g)].map((m) => aCentavos(m[0])).filter((x): x is number => x !== undefined && x > 0);

/** Iguales salvo redondeo (1 centavo, o pesos enteros si uno de los dos no trae centavos). */
export function mismoMonto(a: number, b: number) {
  const d = Math.abs(a - b);
  return d <= 1 || (d < 100 && (a % 100 === 0 || b % 100 === 0));
}

export interface PromesaPorcentaje { texto: string; porcentaje: number; hasta: boolean }
export function porcentajesEn(texto: string): PromesaPorcentaje[] {
  // (?<![\d.,]) evita leer "100%" como "0%" o "12.5%" como "5%".
  return [...texto.matchAll(/(?<![\d.,])(\d{1,2}(?:[.,]\d{1,2})?)\s?%/g)].map((m) => ({
    texto,
    porcentaje: Number(m[1].replace(',', '.')),
    // "hasta" o "up to" justo antes del número.
    hasta: /(hasta|up to)[^\d%]{0,12}$/i.test(texto.slice(Math.max(0, m.index! - 20), m.index)),
  }));
}

/** "envío gratis", "envíos GRATIS", "envío express gratis", "gratis el envío", "free shipping". */
const ENVIO_GRATIS = /env[ií]os?\b[^.$\d|]{0,25}?\bgratis|gratis\s+(el\s+|tu\s+)?env[ií]o|free\s+shipping/i;

/** Montos mencionados junto a "envío gratis" en una misma frase. */
export function montosEnvioGratis(texto: string): { frase: string; montos: number[] }[] {
  return texto
    // Fin de frase: punto seguido de espacio o fin (no el punto decimal de "$1,500.00").
    .split(/[.!?](?=\s|$)|[¡\n•|]+/)
    .filter((f) => ENVIO_GRATIS.test(f))
    .map((f) => ({ frase: f.trim(), montos: montosEn(f) }));
}

/** Compara lo visto en una página de producto con el catálogo. Devuelve las diferencias en palabras. */
export function compararProducto(o: Oferta, l: Pick<LecturaPagina, 'sellos' | 'precioActualVisible' | 'precioAnteriorVisible' | 'textosPrecio'>, moneda: string): string[] {
  const d: string[] = [];
  const $ = (c: number) => dinero(c, moneda);
  if (l.precioActualVisible === undefined) d.push(`No se encontró un precio visible en la página (catálogo: ${$(o.precio)}).`);
  else if (!mismoMonto(l.precioActualVisible, o.precio)) d.push(`Precio actual mostrado ${$(l.precioActualVisible)}; en el catálogo es ${$(o.precio)}.`);
  if (l.precioAnteriorVisible === undefined) d.push(`El catálogo tiene precio anterior ${$(o.anterior)}, pero la página no muestra un precio anterior tachado.`);
  else if (!mismoMonto(l.precioAnteriorVisible, o.anterior)) d.push(`Precio anterior mostrado ${$(l.precioAnteriorVisible)}; en el catálogo es ${$(o.anterior)}.`);
  for (const s of l.sellos) {
    for (const p of porcentajesEn(s))
      if (Math.abs(p.porcentaje - o.descuento) > 1) d.push(`El sello "${s}" dice ${p.porcentaje}%, pero el descuento calculado es ${o.descuento}% (${$(o.anterior)} → ${$(o.precio)}).`);
    if (/ahorra|ahorro|save/i.test(s))
      for (const m of montosEn(s))
        if (!mismoMonto(m, o.anterior - o.precio)) d.push(`El sello "${s}" dice que ahorras ${$(m)}, pero la diferencia calculada es ${$(o.anterior - o.precio)}.`);
  }
  return d;
}

/** Compara las promesas de los banners del inicio con el catálogo y las políticas. */
export function compararInicio(banners: string[], descuentos: number[], politicas: Politica[], moneda: string): string[] {
  const d: string[] = [];
  const max = descuentos.length ? Math.max(...descuentos) : 0;
  for (const b of banners) {
    for (const p of porcentajesEn(b)) {
      const cercanos = descuentos.filter((x) => Math.abs(x - p.porcentaje) <= 1).length;
      if (p.hasta && Math.abs(max - p.porcentaje) > 1)
        d.push(`Banner "${b}" promete hasta ${p.porcentaje}%; el mayor descuento en el catálogo leído es ${max}%.`);
      else if (!p.hasta && cercanos === 0)
        d.push(`Banner "${b}" menciona ${p.porcentaje}%; ningún producto del catálogo leído tiene ese descuento (mayor: ${max}%). Puede ser un cupón o un descuento que solo se aplica en el carrito.`);
    }
  }
  const textoPoliticas = politicas.map((p) => p.texto).join('\n');
  const enPoliticas = montosEnvioGratis(textoPoliticas);
  for (const b of banners)
    for (const { frase, montos } of montosEnvioGratis(b)) {
      if (!politicas.some((p) => p.texto.trim())) {
        d.push(`Banner "${frase}" promete envío gratis, pero no se pudo leer ninguna política de envío o promociones para compararlo.`);
        continue;
      }
      if (!enPoliticas.length) {
        d.push(`Banner "${frase}" promete envío gratis; las políticas leídas no mencionan envío gratis.`);
        continue;
      }
      const montosPol = enPoliticas.flatMap((x) => x.montos);
      for (const m of montos)
        if (montosPol.length && !montosPol.some((x) => mismoMonto(x, m)))
          d.push(`Banner "${frase}" pone envío gratis desde ${dinero(m, moneda)}; la política dice: "${enPoliticas.find((x) => x.montos.length)?.frase}".`);
    }
  return d;
}

// ---------- Lectura de páginas (en el navegador) ----------

/** tsx/esbuild agrega llamadas a __name() en las funciones con nombre; en la página no existe. */
const definirName = (sesion: Sesion) => sesion.pagina.evaluate('globalThis.__name ??= (f) => f');

/** Banners y textos de promoción visibles del inicio. */
async function leerBanners(sesion: Sesion): Promise<string[]> {
  await definirName(sesion);
  return sesion.pagina.evaluate(() => {
    const vis = (e: Element) => {
      const r = (e as HTMLElement).getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const limpio = (t: string) => t.replace(/\s+/g, ' ').trim();
    const sel = '[class*="announcement"], [class*="banner"], [class*="slideshow"], [class*="slide"], [class*="hero"], [class*="promo"], [class*="marquee"], [class*="ticker"], [id*="announcement"], [class*="countdown"]';
    const vistos = new Set<string>();
    const out: string[] = [];
    for (const e of document.querySelectorAll(sel)) {
      if (!vis(e)) continue;
      // Texto por línea, para no mezclar varios mensajes en uno.
      for (const linea of ((e as HTMLElement).innerText || '').split('\n').map(limpio)) {
        if (linea.length < 4 || linea.length > 200 || vistos.has(linea)) continue;
        // Solo precios (tarjetas de producto de un carrusel): no son una promesa.
        if (/^[\s$\d.,]*(MXN)?[\s$\d.,]*$/i.test(linea)) continue;
        if (!/%|gratis|env[ií]o|descuento|ofert|promo|rebaja|sale|off|2x1|3x2|meses|msi|c[oó]digo|cup[oó]n|\$\s?\d/i.test(linea)) continue;
        vistos.add(linea);
        out.push(linea);
      }
    }
    return out.slice(0, 40);
  });
}

/** Precios, sellos y promesas de la zona del producto. */
async function leerZonaProducto(sesion: Sesion) {
  await definirName(sesion);
  return sesion.pagina.evaluate(() => {
    const vis = (e: Element) => {
      const r = (e as HTMLElement).getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const texto = (e: Element) => ((e as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
    const form = document.querySelector('form[action*="/cart/add"]');
    const main = document.querySelector('main') ?? document.body;
    let zona: Element = main;
    for (let e = form?.parentElement; e && e !== main; e = e.parentElement) {
      if (e.querySelector('[class*="price"]') && e.querySelector('h1, [class*="title"]')) {
        zona = e;
        break;
      }
    }
    const unicos = (xs: string[]) => [...new Set(xs)];
    const precios = unicos(
      [...zona.querySelectorAll('[class*="price"], [itemprop="price"], [data-product-price]')]
        .filter(vis)
        .map(texto)
        .filter((t) => /\$\s?\d/.test(t) && t.length <= 200),
    );
    // El bloque de precio más corto que contiene todos los montos de los demás suele ser el principal.
    const anteriores = unicos(
      [...zona.querySelectorAll('s, del, [class*="compare"], [class*="regular"], [class*="was-price"], [class*="old-price"]')]
        .filter(vis)
        .map(texto)
        .filter((t) => /\$\s?\d/.test(t) && t.length <= 80),
    );
    const sellos = unicos(
      [...zona.querySelectorAll('[class*="badge"], [class*="sticker"], [class*="tag"], [class*="sale"], [class*="discount"], [class*="descuento"], [class*="save"], [class*="ahorr"], [class*="label"]:not(label)')]
        .filter(vis)
        .filter((e) => !e.closest('select, option, button, input, label'))
        .map(texto)
        .filter((t) => t.length > 0 && t.length <= 40 && !/^\$\s?\d[\d.,]*$/.test(t) && /%|ofert|descuento|ahorr|sale|off|rebaja|promo|gratis|nuevo|agotad|-\s?\$/i.test(t)),
    );
    const promesas = unicos(
      [...zona.querySelectorAll('p, span, li, div, strong, a')]
        .filter((e) => e.children.length === 0 && vis(e))
        .map(texto)
        .filter((t) => t.length >= 6 && t.length <= 200 && /env[ií]o|gratis|meses sin intereses|\bmsi\b|2x1|3x2|\d{1,2}\s?%/i.test(t)),
    ).slice(0, 15);
    return { precios, anteriores, sellos, promesas };
  });
}

// ---------- Revisión ----------

export const promesas: Revision<Preparado> = {
  id: 'promesas',
  nombre: 'Promesas contra precio (banners, sellos y políticas)',

  async preparar(sesion, h) {
    const moneda = (await sesion.carrito()).currency || 'MXN';

    // Catálogo: productos con precio anterior mayor que el actual.
    const enOferta: Oferta[] = [];
    let leidos = 0;
    for (let pagina = 1; pagina <= h.config.paginasCatalogo; pagina++) {
      const ruta = `/products.json?limit=250&page=${pagina}`;
      let r;
      try {
        r = await sesion.json<{ products: ProductoCatalogo[] }>(ruta);
      } catch (e) {
        if (e instanceof BloqueoDetectado) throw e;
        h.coberturaIncompleta(`Promesas: el catálogo (/products.json) falló en la página ${pagina}: ${mensaje(e)}.`);
        break;
      }
      if (r.estado !== 200 || !Array.isArray(r.datos?.products)) {
        h.coberturaIncompleta(`Promesas: el catálogo (/products.json) respondió HTTP ${r.estado} en la página ${pagina}.`);
        break;
      }
      const lista = r.datos!.products;
      if (!lista.length) break;
      leidos += lista.length;
      for (const p of lista) {
        let mejor: Oferta | undefined;
        for (const v of p.variants ?? []) {
          const precio = centavos(v.price);
          const anterior = centavos(v.compare_at_price);
          if (!(anterior > precio) || precio <= 0 || v.available === false) continue;
          const descuento = redondear1(((anterior - precio) / anterior) * 100);
          if (!mejor || descuento > mejor.descuento)
            mejor = { handle: p.handle, titulo: p.title, varianteId: v.id, varianteTitulo: v.title, multiples: p.variants.length > 1, precio, anterior, descuento };
        }
        if (mejor) enOferta.push(mejor);
      }
      if (pagina === h.config.paginasCatalogo)
        h.coberturaIncompleta(`Promesas: el catálogo puede tener más de ${leidos} productos (se leyeron ${pagina} páginas).`);
    }
    // Los de mayor descuento primero (ahí es donde un sello o banner suele no cuadrar).
    const ofertas = [...enOferta].sort((a, b) => b.descuento - a.descuento).slice(0, MAX_OFERTAS);
    h.log(`Promesas: ${leidos} productos leídos; ${enOferta.length} en oferta y disponibles; se abren ${ofertas.length}.`);
    if (enOferta.length > MAX_OFERTAS) h.log(`Promesas: se revisan los ${MAX_OFERTAS} de mayor descuento; los demás solo se usan para comparar los banners.`);

    // Políticas: envío (ruta estándar de Shopify) y las páginas de envío/promociones que enlaza el inicio.
    const politicas: Politica[] = [];
    const rutas = new Map<string, string>([['/policies/shipping-policy', 'Política de envío']]);
    try {
      await sesion.ir('/');
      await definirName(sesion);
      const enlaces = await sesion.pagina.evaluate(() =>
        [...document.querySelectorAll('a[href]')].map((a) => ({ href: (a as HTMLAnchorElement).href, texto: ((a as HTMLElement).innerText || a.textContent || '').replace(/\s+/g, ' ').trim() })),
      );
      for (const e of enlaces) {
        let u: URL;
        try {
          u = new URL(e.href);
        } catch {
          continue;
        }
        if (u.host !== sesion.base.host || !/^\/(pages|policies)\//.test(u.pathname)) continue;
        if (!/env[ií]o|envios|shipping|promoci|descuento|t[eé]rminos.*promo|bases|cupon|cupón/i.test(`${e.texto} ${u.pathname}`)) continue;
        if (!rutas.has(u.pathname) && rutas.size < 5) rutas.set(u.pathname, e.texto || u.pathname);
      }
    } catch (e) {
      if (e instanceof BloqueoDetectado) throw e;
      h.error(`Promesas: no se pudo leer el inicio para buscar políticas: ${mensaje(e)}`);
    }
    for (const [ruta, titulo] of rutas) {
      try {
        const { estado, urlFinal } = await sesion.ir(ruta);
        const texto = estado < 400 ? await sesion.pagina.locator('main').first().innerText().catch(() => sesion.pagina.locator('body').innerText()) : '';
        politicas.push({ titulo, url: urlFinal, estado, texto: texto.replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000) });
        h.log(`Promesas: política "${titulo}" (${ruta}) → HTTP ${estado}, ${texto.length} caracteres.`);
      } catch (e) {
        if (e instanceof BloqueoDetectado) throw e;
        h.error(`Promesas: no se pudo leer ${ruta}: ${mensaje(e)}`);
      }
    }
    if (!politicas.some((p) => p.texto)) h.coberturaIncompleta('Promesas: no se pudo leer ninguna política de envío o promociones.');

    return { moneda, ofertas, descuentosCatalogo: enOferta.map((o) => o.descuento), productosEnOferta: enOferta.length, politicas, inicio: [], productos: new Map() };
  },

  async ejecutar({ sesion, preparado: p, guardarCaptura, error }) {
    const d = sesion.dispositivo;

    // Inicio.
    const inicio: LecturaPagina = { dispositivo: d, url: sesion.url('/'), banners: [], sellos: [], textosPrecio: [], diferencias: [], capturas: [] };
    try {
      const { estado, urlFinal } = await sesion.ir('/');
      Object.assign(inicio, { estado, urlFinal });
      inicio.banners = await leerBanners(sesion);
      inicio.capturas.push({ tipo: 'inicio', dispositivo: d, descripcion: `Inicio en ${d}`, archivo: await guardarCaptura(await sesion.captura(), 'inicio', 'inicio', d) });
      inicio.diferencias = compararInicio(inicio.banners, p.descuentosCatalogo, p.politicas, p.moneda);
    } catch (e) {
      if (e instanceof BloqueoDetectado) throw e;
      inicio.error = mensaje(e);
      error(`[${d}] Promesas, inicio: ${mensaje(e)}`);
    }
    p.inicio.push(inicio);

    // Productos en oferta.
    for (const o of p.ofertas) {
      const ruta = `/products/${encodeURIComponent(o.handle)}${o.multiples ? `?variant=${o.varianteId}` : ''}`;
      const l: LecturaPagina = { dispositivo: d, url: sesion.url(ruta), banners: [], sellos: [], textosPrecio: [], diferencias: [], capturas: [] };
      try {
        const { estado, urlFinal } = await sesion.ir(ruta);
        Object.assign(l, { estado, urlFinal });
        if (estado >= 400) {
          l.diferencias.push(`La página respondió HTTP ${estado}.`);
        } else {
          const z = await leerZonaProducto(sesion);
          l.textosPrecio = z.precios;
          l.sellos = z.sellos;
          l.banners = z.promesas;
          const anteriores = z.anteriores.flatMap(montosEn);
          l.precioAnteriorVisible = anteriores[0];
          const montos = [...new Set(z.precios.flatMap(montosEn))].filter((m) => !anteriores.some((a) => mismoMonto(a, m)));
          // Sin precio tachado reconocible: si hay dos montos, el mayor es el anterior.
          if (l.precioAnteriorVisible === undefined && montos.length >= 2) l.precioAnteriorVisible = Math.max(...montos);
          const actuales = montos.filter((m) => l.precioAnteriorVisible === undefined || !mismoMonto(m, l.precioAnteriorVisible));
          l.precioActualVisible = actuales.find((m) => mismoMonto(m, o.precio)) ?? actuales[0];
          l.capturas.push({ tipo: 'producto', dispositivo: d, descripcion: `Producto en oferta en ${d}`, archivo: await guardarCaptura(await sesion.captura(), o.handle, 'producto', d) });
          l.diferencias = compararProducto(o, l, p.moneda);
          // Promesas de envío gratis en la página del producto, contra las políticas.
          const extra = compararInicio(z.promesas.filter((t) => montosEnvioGratis(t).length), [], p.politicas, p.moneda).filter((x) => /env[ií]o/i.test(x));
          l.diferencias.push(...extra.map((x) => x.replace(/^Banner/, 'Texto del producto')));
        }
      } catch (e) {
        if (e instanceof BloqueoDetectado) throw e;
        l.error = mensaje(e);
        l.diferencias.push(`Error al leer la página: ${mensaje(e)}.`);
        error(`[${d}] Promesas, ${o.handle}: ${mensaje(e)}`);
      }
      const lista = p.productos.get(o.handle) ?? [];
      lista.push(l);
      p.productos.set(o.handle, lista);
    }
  },

  datos: (p) => datosPromesas(p),

  async finalizar({ preparado: p, registrar, clasificar, dispositivos }) {
    const textoDisp = (ds: Dispositivo[]) => (ds.length === 2 ? 'móvil y escritorio' : (ds[0] ?? 'ningún dispositivo'));

    /** Une las diferencias de los dispositivos; marca las que solo salen en uno. */
    const unir = (ls: LecturaPagina[]) => {
      const todas = [...new Set(ls.flatMap((l) => l.diferencias))];
      return todas.map((x) => {
        const en = ls.filter((l) => l.diferencias.includes(x)).map((l) => l.dispositivo);
        return en.length === ls.length && ls.length === dispositivos.length ? x : `${x} (solo en ${textoDisp(en)})`;
      });
    };

    // Inicio.
    if (p.inicio.length) {
      const dif = unir(p.inicio);
      if (dif.length) {
        const base = p.inicio[0];
        const id = await registrar({
          revision: 'promesas',
          titulo: 'Revisar a mano: promesas del inicio contra catálogo y políticas',
          severidad: null,
          clasificacion: 'revisar a mano',
          dispositivos: p.inicio.map((l) => l.dispositivo),
          diferencias: dif,
          url: base.url,
          urlFinal: base.urlFinal ?? base.url,
          origen: `Banners leídos: ${[...new Set(p.inicio.flatMap((l) => l.banners))].map((b) => `"${b}"`).join('; ') || 'ninguno'}. Políticas: ${p.politicas.map((x) => `${x.titulo} (${x.url})`).join('; ') || 'ninguna'}.`,
          precioVisible: null,
          pasos: [`Abrir ${base.url} y leer los banners.`, ...p.politicas.map((x) => `Leer "${x.titulo}": ${x.url}.`), 'Comparar cada promesa con el catálogo y la política (los sellos dentro de imágenes no se leyeron).'],
          esperado: 'Una persona debe confirmar si lo que prometen los banners coincide con los precios y las políticas.',
          actual: dif.join(' '),
          capturas: p.inicio.flatMap((l) => l.capturas),
        });
        clasificar({ handle: '(inicio)', producto: 'Inicio', dispositivos: p.inicio.map((l) => l.dispositivo), clasificacion: 'revisar a mano', motivo: dif.join(' '), url: base.url, urlFinal: base.urlFinal, hallazgo: id });
      }
    }

    // Productos.
    for (const o of p.ofertas) {
      const ls = p.productos.get(o.handle) ?? [];
      if (!ls.length) continue;
      const dif = unir(ls);
      if (!dif.length) continue;
      const base = ls[0];
      const nombre = o.multiples ? `${o.titulo} (${o.varianteTitulo})` : o.titulo;
      const id = await registrar({
        revision: 'promesas',
        titulo: `Revisar a mano: ${nombre}`,
        severidad: null,
        clasificacion: 'revisar a mano',
        dispositivos: ls.map((l) => l.dispositivo),
        diferencias: dif,
        url: base.url,
        urlFinal: base.urlFinal ?? base.url,
        origen: `Catálogo: antes ${dinero(o.anterior, p.moneda)}, ahora ${dinero(o.precio, p.moneda)}, descuento calculado ${o.descuento}%. Sellos de texto: ${[...new Set(ls.flatMap((l) => l.sellos))].map((s) => `"${s}"`).join(', ') || 'ninguno'}.`,
        precioVisible: base.textosPrecio[0] ?? null,
        pasos: [`Abrir ${base.url}.`, 'Comparar precio actual, precio anterior y sellos con el catálogo (los sellos dentro de imágenes no se leyeron).'],
        esperado: 'Una persona debe confirmar si el precio, el precio anterior y los sellos coinciden con el descuento real.',
        actual: dif.join(' '),
        capturas: ls.flatMap((l) => l.capturas),
      });
      clasificar({ handle: o.handle, producto: nombre, dispositivos: ls.map((l) => l.dispositivo), clasificacion: 'revisar a mano', motivo: dif.join(' '), url: base.url, urlFinal: base.urlFinal, hallazgo: id, error: ls.some((l) => !!l.error) });
    }
  },
};

/** Datos completos para guardar en hallazgos.json (coincidan o no). */
export function datosPromesas(p: Preparado) {
  return {
    moneda: p.moneda,
    productosEnOferta: p.productosEnOferta,
    descuentoMaximoCatalogo: p.descuentosCatalogo.length ? Math.max(...p.descuentosCatalogo) : null,
    politicas: p.politicas,
    inicio: p.inicio,
    productos: p.ofertas.map((o) => ({ ...o, lecturas: p.productos.get(o.handle) ?? [] })),
  };
}
