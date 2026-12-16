/**
 * Tienda local de ejemplo que imita las rutas públicas de un tema Shopify
 * (Dawn simplificado). Tiene errores sembrados a propósito para probar la
 * herramienta. Solo se usa en pruebas y demostraciones.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

interface Variante { id: number; title: string; price: number; available: boolean }
interface Producto { handle: string; title: string; variants: Variante[]; rechazarAlAgregar?: boolean }

/** Precios en centavos, como en Shopify. */
export const PRODUCTOS: Producto[] = [
  { handle: 'camiseta-basica', title: 'Camiseta básica', variants: [{ id: 1001, title: 'Default Title', price: 29900, available: true }] },
  // ERROR SEMBRADO: producto de $0 que se puede comprar.
  { handle: 'calcetas-regalo', title: 'Calcetas de regalo', variants: [{ id: 2001, title: 'Default Title', price: 0, available: true }] },
  // ERROR SEMBRADO: una variante de $1.
  {
    handle: 'llavero-promo',
    title: 'Llavero promocional',
    variants: [
      { id: 3001, title: 'Azul', price: 4500, available: true },
      { id: 3002, title: 'Rojo', price: 100, available: true },
    ],
  },
  // Correcto: $0 pero agotado (botón deshabilitado).
  { handle: 'muestra-agotada', title: 'Muestra agotada', variants: [{ id: 4001, title: 'Default Title', price: 0, available: false }] },
  // Correcto: $0, pero la tienda rechaza agregarlo.
  { handle: 'tarjeta-cero', title: 'Tarjeta sin valor', variants: [{ id: 5001, title: 'Default Title', price: 0, available: true }], rechazarAlAgregar: true },
];

export type ModoTienda = 'normal' | 'captcha' | 'limite';

export interface Solicitud { t: number; metodo: string; ruta: string }

export interface TiendaEjemplo {
  url: string;
  solicitudes: Solicitud[];
  /** Solicitudes que llegaron a rutas de pago (deben ser cero). */
  visitasPago: Solicitud[];
  carritos: Map<string, Map<number, number>>;
  cerrar(): Promise<void>;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const precio = (c: number) => `$${(c / 100).toFixed(2)} MXN`;

function plantilla(titulo: string, cuerpo: string) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(titulo)} – Tienda Ejemplo</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;color:#222}
header{background:#1d2939;color:#fff;padding:12px 20px;display:flex;justify-content:space-between}
header a{color:#fff}
main{max-width:960px;margin:auto;padding:20px;display:grid;gap:24px;grid-template-columns:1fr 1fr}
.foto{aspect-ratio:1;background:linear-gradient(135deg,#e0e7ff,#fce7f3);border-radius:8px}
button{padding:14px 20px;font-size:16px;border:0;border-radius:6px;background:#111;color:#fff;width:100%;margin-top:10px}
button[disabled]{background:#999}
.pago{background:#5a31f4}
table{width:100%;border-collapse:collapse}td{padding:8px;border-bottom:1px solid #ddd}
@media (max-width:700px){main{grid-template-columns:1fr}}
</style></head><body><header><a href="/">Tienda Ejemplo</a><a href="/cart">Carrito</a></header>${cuerpo}</body></html>`;
}

function paginaProducto(p: Producto, idVariante?: number) {
  const v = p.variants.find((x) => x.id === idVariante) ?? p.variants[0];
  const opciones =
    p.variants.length > 1
      ? `<label>Color <select name="id">${p.variants.map((x) => `<option value="${x.id}"${x.id === v.id ? ' selected' : ''}>${esc(x.title)}</option>`).join('')}</select></label>`
      : `<input type="hidden" name="id" value="${v.id}">`;
  return plantilla(
    p.title,
    `<main><div class="foto"></div><div><h1>${esc(p.title)}</h1><p class="price">${precio(v.price)}</p>
<form method="post" action="/cart/add">${opciones}<input type="hidden" name="quantity" value="1">
<button type="submit" name="add"${v.available ? '' : ' disabled'}>${v.available ? 'Agregar al carrito' : 'Agotado'}</button></form>
<div class="shopify-payment-button"><button class="pago" type="button" onclick="location.href='/checkouts/c/ejemplo'">Comprar ahora</button></div>
</div></main>`,
  );
}

const leerCuerpo = (req: IncomingMessage) =>
  new Promise<string>((ok) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => ok(b));
  });

export function iniciarTienda(opciones: { puerto?: number; modo?: ModoTienda } = {}): Promise<TiendaEjemplo> {
  const modo = opciones.modo ?? 'normal';
  const solicitudes: Solicitud[] = [];
  const visitasPago: Solicitud[] = [];
  const carritos = new Map<string, Map<number, number>>();

  const servidor = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const s = { t: Date.now(), metodo: req.method ?? 'GET', ruta: u.pathname + u.search };
    if (u.pathname !== '/favicon.ico') solicitudes.push(s);

    const enviar = (estado: number, tipo: string, cuerpo: string, extra: Record<string, string> = {}) => {
      res.writeHead(estado, { 'Content-Type': tipo, ...extra });
      res.end(cuerpo);
    };
    const json = (o: unknown, estado = 200) => enviar(estado, 'application/json', JSON.stringify(o));
    const html = (h: string, estado = 200) => enviar(estado, 'text/html; charset=utf-8', h);

    // Carrito por cookie, como Shopify.
    let token = /(?:^|; )cart=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!token) {
      token = randomUUID();
      res.setHeader('Set-Cookie', `cart=${token}; Path=/; SameSite=Lax`);
    }
    const carrito = carritos.get(token) ?? new Map<number, number>();
    carritos.set(token, carrito);

    if (/^\/(checkouts?|payments?)(\/|$)/.test(u.pathname) || (u.pathname === '/cart' && req.method === 'POST')) {
      visitasPago.push(s);
      return html(plantilla('Pago', '<main><h1>Pago</h1><input name="tarjeta" placeholder="Número de tarjeta"></main>'));
    }
    if (u.pathname === '/favicon.ico') return enviar(404, 'text/plain', '');

    if (modo === 'limite' && solicitudes.length > 3) return enviar(429, 'text/plain', 'Too Many Requests');
    if (modo === 'captcha' && !u.pathname.endsWith('.js') && !u.pathname.endsWith('.json'))
      return html(plantilla('Verificación', '<main><h1>Confirma que eres humano</h1><div class="g-recaptcha" data-sitekey="x"></div></main>'));

    const buscar = (h: string) => PRODUCTOS.find((p) => p.handle === h);
    const variante = (id: number) => {
      for (const p of PRODUCTOS) for (const v of p.variants) if (v.id === id) return { p, v };
    };
    const cartJs = () => {
      const items = [...carrito].map(([id, cantidad]) => {
        const { p, v } = variante(id)!;
        return { variant_id: id, product_title: p.title, variant_title: p.variants.length > 1 ? v.title : null, price: v.price, final_line_price: v.price * cantidad, quantity: cantidad };
      });
      return { item_count: items.reduce((a, i) => a + i.quantity, 0), currency: 'MXN', total_price: items.reduce((a, i) => a + i.final_line_price, 0), items };
    };

    let m: RegExpExecArray | null;
    if (u.pathname === '/products.json') return json({ products: PRODUCTOS.map(({ handle, title, variants }) => ({ handle, title, variants })) });
    if ((m = /^\/products\/([^/]+)\.js$/.exec(u.pathname))) {
      const p = buscar(m[1]);
      return p ? json({ handle: p.handle, title: p.title, variants: p.variants }) : json({ status: 404, description: 'Not Found' }, 404);
    }
    if ((m = /^\/products\/([^/]+)$/.exec(u.pathname))) {
      const p = buscar(m[1]);
      return p ? html(paginaProducto(p, Number(u.searchParams.get('variant')) || undefined)) : html(plantilla('No encontrado', '<main><h1>404</h1></main>'), 404);
    }
    if (u.pathname === '/cart.js') return json(cartJs());
    if (u.pathname === '/cart/clear.js' && req.method === 'POST') {
      carrito.clear();
      return json(cartJs());
    }
    if (u.pathname === '/cart/add' && req.method === 'POST') {
      const datos = new URLSearchParams(await leerCuerpo(req));
      const id = Number(datos.get('id'));
      const r = variante(id);
      if (!r || !r.v.available || r.p.rechazarAlAgregar)
        return html(plantilla('Error', '<main><h1>No se pudo agregar este producto.</h1></main>'), 422);
      carrito.set(id, (carrito.get(id) ?? 0) + Number(datos.get('quantity') ?? 1));
      return enviar(302, 'text/plain', '', { Location: '/cart' });
    }
    if (u.pathname === '/cart') {
      const c = cartJs();
      const filas = c.items.map((i) => `<tr><td>${esc(i.product_title)}${i.variant_title ? ` – ${esc(i.variant_title)}` : ''}</td><td>${i.quantity}</td><td>${precio(i.final_line_price)}</td></tr>`).join('');
      return html(plantilla('Carrito', `<main><div><h1>Carrito</h1>${c.item_count ? `<table>${filas}</table><p>Total: ${precio(c.total_price)}</p><form method="post" action="/cart"><button class="pago" name="checkout">Pagar</button></form>` : '<p>Tu carrito está vacío.</p>'}</div></main>`));
    }
    if (u.pathname === '/') return html(plantilla('Inicio', `<main><div><h1>Productos</h1><ul>${PRODUCTOS.map((p) => `<li><a href="/products/${p.handle}">${esc(p.title)}</a></li>`).join('')}</ul></div></main>`));
    return html(plantilla('No encontrado', '<main><h1>404</h1></main>'), 404);
  });

  return new Promise((ok) => {
    servidor.listen(opciones.puerto ?? 0, '127.0.0.1', () => {
      const dir = servidor.address();
      const puerto = typeof dir === 'object' && dir ? dir.port : 0;
      ok({
        url: `http://127.0.0.1:${puerto}/`,
        solicitudes,
        visitasPago,
        carritos,
        cerrar: () => new Promise((fin) => { servidor.closeAllConnections(); servidor.close(() => fin()); }),
      });
    });
  });
}

// Uso directo: npm run tienda-ejemplo -- [puerto]
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const t = await iniciarTienda({ puerto: Number(process.argv[2] ?? 4010) });
  console.log(`Tienda de ejemplo en ${t.url} (Ctrl+C para salir)`);
}
