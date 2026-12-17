import { devices, type Browser, type BrowserContext, type Page, type Response } from 'playwright';
import type { Dispositivo, RecursoFallido } from './tipos.ts';
import type { Ritmo } from './ritmo.ts';

/** Se lanza cuando la tienda muestra CAPTCHA, desafío, contraseña o limita el tráfico. */
export class BloqueoDetectado extends Error {
  constructor(motivo: string, public url: string) {
    super(`Bloqueo detectado (${motivo}) en ${url}. La revisión se detiene; no se intenta evadirlo.`);
    this.name = 'BloqueoDetectado';
  }
}

/** Se lanza cuando /cart.js no responde como un carrito de Shopify. */
export class NoEsShopify extends Error {
  constructor(detalle: string, public url: string) {
    super(`La tienda no parece Shopify: ${url} ${detalle}. Esta herramienta solo revisa tiendas Shopify; no se hizo ninguna otra prueba.`);
    this.name = 'NoEsShopify';
  }
}

const PERFILES: Record<Dispositivo, Parameters<Browser['newContext']>[0]> = {
  // Se usa la emulación de Pixel 7 sin forzar otro motor de navegador.
  móvil: (({ defaultBrowserType: _ignorado, ...resto }) => resto)(devices['Pixel 7']),
  escritorio: { viewport: { width: 1366, height: 900 } },
};

/** Rutas y dominios que llevan al pago. Ninguna solicitud hacia ellos sale del navegador. */
const RUTA_PAGO = /\/(checkouts?|payments?|wallets|checkout_\w+)(\/|$|\?)/i;
const HOST_PAGO = /(^|\.)(shop\.app|pay\.shopify\.com|checkout\.shopify\.com|paypal\.com|stripe\.com|mercadopago\.com(\.\w+)?|klarna\.com|afterpay\.com)$/i;

export function esSolicitudDePago(url: string, metodo: string, cuerpo: string | null): boolean {
  const u = new URL(url);
  if (HOST_PAGO.test(u.hostname) || RUTA_PAGO.test(u.pathname)) return true;
  // El botón "Pagar" del carrito envía el formulario /cart con name="checkout".
  if (metodo === 'POST' && /^\/cart\/?$/.test(u.pathname) && /(^|&)checkout(=|&|$)/.test(cuerpo ?? '')) return true;
  if (u.searchParams.has('checkout')) return true;
  return false;
}

const SELECTORES_BLOQUEO = [
  'iframe[src*="captcha"]',
  '.g-recaptcha',
  '.h-captcha',
  '#challenge-form',
  'form[action*="/challenge"]',
  '[id^="cf-chl"]',
  'form[action*="/password"] input[type="password"]',
];

/**
 * Un navegador aislado (cookies y carrito propios) para un dispositivo.
 * Toda acción iniciada por la herramienta pasa por el ritmo y por la
 * detección de bloqueos.
 */
export class Sesion {
  private constructor(
    readonly dispositivo: Dispositivo,
    readonly base: URL,
    readonly contexto: BrowserContext,
    readonly pagina: Page,
    private ritmo: Ritmo,
    private bitacora: string[],
  ) {}

  static async abrir(navegador: Browser, dispositivo: Dispositivo, base: string, ritmo: Ritmo, bitacora: string[], recursos?: RecursoFallido[]) {
    const contexto = await navegador.newContext({ ...PERFILES[dispositivo], locale: 'es-MX' });
    // Recursos que la página pidió y no cargaron (p. ej. scripts de terceros
    // que la red o un proxy rechazan). Las solicitudes de pago que la propia
    // herramienta impide no cuentan.
    if (recursos)
      contexto.on('requestfailed', (s) => {
        const error = s.failure()?.errorText ?? 'desconocido';
        if (/BLOCKED_BY_CLIENT/i.test(error)) return;
        let host: string;
        try {
          host = new URL(s.url()).host;
        } catch {
          return;
        }
        if (/ERR_ABORTED/i.test(error)) return; // navegación cancelada por la propia página; no es un bloqueo
        const r = recursos.find((x) => x.host === host && x.error === error);
        if (r) {
          r.veces++;
          if (!r.dispositivos.includes(dispositivo)) r.dispositivos.push(dispositivo);
          if (!r.tipos.includes(s.resourceType())) r.tipos.push(s.resourceType());
        } else recursos.push({ host, error, veces: 1, dispositivos: [dispositivo], tipos: [s.resourceType()], ejemplo: s.url().split('?')[0].slice(0, 200) });
      });
    const yaRegistrado = new Set<string>();
    await contexto.route('**/*', (ruta) => {
      const s = ruta.request();
      if (esSolicitudDePago(s.url(), s.method(), s.postData())) {
        const clave = `${s.method()} ${s.url().split('?')[0]}`;
        if (!yaRegistrado.has(clave)) {
          yaRegistrado.add(clave);
          bitacora.push(`[${dispositivo}] Solicitud de pago impedida: ${clave}`);
        }
        return ruta.abort('blockedbyclient');
      }
      return ruta.continue();
    });
    const pagina = await contexto.newPage();
    return new Sesion(dispositivo, new URL(base), contexto, pagina, ritmo, bitacora);
  }

  url(ruta: string): string {
    return new URL(ruta, this.base).toString();
  }

  /**
   * Navega con pausa previa y revisa si la respuesta es un bloqueo.
   * Devuelve el código HTTP final y la URL donde terminó tras redirecciones.
   */
  async ir(ruta: string): Promise<{ estado: number; urlFinal: string; respuesta: Response | null }> {
    await this.ritmo.esperar();
    const respuesta = await this.pagina.goto(this.url(ruta), { waitUntil: 'domcontentloaded' });
    await this.pagina.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await this.comprobarBloqueo(respuesta?.status());
    return { estado: respuesta?.status() ?? 0, urlFinal: this.pagina.url(), respuesta };
  }

  /** Hace clic con pausa previa y espera a que la página se calme. */
  async clic(selector: ReturnType<Page['locator']>): Promise<void> {
    await this.ritmo.esperar();
    await selector.click();
    await this.pagina.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await this.pagina.waitForTimeout(500);
    await this.comprobarBloqueo();
  }

  /** Consulta JSON de la tienda (comparte cookies con el navegador). */
  async json<T>(ruta: string, metodo: 'GET' | 'POST' = 'GET'): Promise<{ estado: number; datos: T | null }> {
    await this.ritmo.esperar();
    const url = this.url(ruta);
    if (esSolicitudDePago(url, metodo, null)) throw new Error(`Ruta de pago no permitida: ${ruta}`);
    const r = await this.contexto.request.fetch(url, { method: metodo, headers: { Accept: 'application/json' } });
    if (r.status() === 429 || r.status() === 403) throw new BloqueoDetectado(`HTTP ${r.status()}`, url);
    let datos: T | null = null;
    try {
      datos = (await r.json()) as T;
    } catch {
      /* respuesta sin JSON */
    }
    return { estado: r.status(), datos };
  }

  async comprobarBloqueo(estado?: number): Promise<void> {
    const url = this.pagina.url();
    if (estado === 429 || estado === 403) throw new BloqueoDetectado(`HTTP ${estado}`, url);
    const ruta = new URL(url).pathname;
    if (/^\/(challenge|password)(\/|$)/.test(ruta)) throw new BloqueoDetectado(`página ${ruta}`, url);
    for (const sel of SELECTORES_BLOQUEO) {
      if ((await this.pagina.locator(sel).count()) > 0) throw new BloqueoDetectado(`CAPTCHA o desafío (${sel})`, url);
    }
  }

  /** Confirma que la tienda es Shopify consultando /cart.js. */
  async detectarShopify(): Promise<CarritoShopify> {
    const url = this.url('/cart.js');
    let respuesta;
    try {
      respuesta = await this.json<Partial<CarritoShopify>>('/cart.js');
    } catch (e) {
      if (e instanceof BloqueoDetectado) throw e;
      throw new Error(`No se pudo conectar con ${url}: ${(e as Error).message.split('\n')[0].replace(/^.*?: /, '')}`);
    }
    const { estado, datos } = respuesta;
    if (estado !== 200) throw new NoEsShopify(`respondió HTTP ${estado}`, url);
    const ok = datos && typeof datos.token === 'string' && typeof datos.item_count === 'number' && Array.isArray(datos.items);
    if (!ok) throw new NoEsShopify('no devolvió un carrito de Shopify (faltan token, item_count o items)', url);
    return datos as CarritoShopify;
  }

  /** Texto del primer precio visible en la página del producto, o null. */
  async precioVisible(): Promise<string | null> {
    const candidatos = this.pagina.locator(
      'main [itemprop="price"], main [data-product-price], main .price, main .product__price, main .price-item, main [class*="price"], [itemprop="price"], .price',
    );
    const n = Math.min(await candidatos.count(), 15);
    for (let i = 0; i < n; i++) {
      const c = candidatos.nth(i);
      if (!(await c.isVisible().catch(() => false))) continue;
      const texto = (await c.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      if (/\d/.test(texto) && texto.length <= 80) return texto;
    }
    return null;
  }

  async carrito(): Promise<CarritoShopify> {
    const { datos } = await this.json<CarritoShopify>('/cart.js');
    if (!datos) throw new Error('No se pudo leer /cart.js');
    return datos;
  }

  /** Vacía el carrito y confirma que quedó en cero. Devuelve true si quedó vacío. */
  async vaciarCarrito(): Promise<boolean> {
    await this.json('/cart/clear.js', 'POST');
    const c = await this.carrito();
    return c.item_count === 0;
  }

  async captura(): Promise<Buffer> {
    return this.pagina.screenshot({ fullPage: true });
  }

  async cerrar() {
    await this.contexto.close();
  }
}

export interface CarritoShopify {
  token: string;
  item_count: number;
  currency: string;
  total_price: number;
  items: { variant_id: number; product_id?: number; product_title: string; variant_title: string | null; price: number; final_line_price: number; quantity: number }[];
}
