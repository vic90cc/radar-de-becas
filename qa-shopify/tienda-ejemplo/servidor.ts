/**
 * Tienda local de ejemplo que imita las rutas públicas de un tema Shopify
 * (Dawn simplificado). Tiene casos sembrados a propósito para probar la
 * herramienta. Solo se usa en pruebas y demostraciones.
 */
import { createServer, type IncomingMessage } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

interface Variante { id: number; title: string; price: number; available: boolean; compare_at_price?: number }
interface Producto {
  handle: string;
  title: string;
  tags?: string[];
  product_type?: string;
  variants: Variante[];
  /** No aparece en /products.json (sí en el buscador y en su URL). */
  oculto?: boolean;
  /** La tienda rechaza agregarlo al carrito. */
  rechazarAlAgregar?: boolean;
  /** La página no muestra precio. */
  sinPrecio?: boolean;
  /** En el carrito aparece como "Artículo" (hace fallar la captura que exige ver el nombre). */
  sinNombreEnCarrito?: boolean;
  /** La página del producto responde HTTP 500. */
  paginaRota?: boolean;
  /** El botón de agregar está oculto en pantallas chicas. */
  soloEscritorio?: boolean;
  /** Sello de texto junto al precio (p. ej. "-40%"). */
  sello?: string;
  /** Precio que muestra la página si no coincide con el catálogo (centavos). */
  precioPagina?: number;
}

/** Precios en centavos, como en Shopify. */
export const PRODUCTOS: Producto[] = [
  // Normal: no es candidato.
  { handle: 'camiseta-basica', title: 'Camiseta básica', variants: [{ id: 1001, title: 'Default Title', price: 29900, available: true }] },
  // Falso positivo: "a prueba de agua" → descartado sin abrir la página.
  { handle: 'chamarra-impermeable', title: 'Chamarra a prueba de agua', variants: [{ id: 1101, title: 'Default Title', price: 120000, available: true }] },
  // COMPRABLE (crítica): REGALO + $0.
  { handle: 'calcetas-regalo', title: 'Calcetas de regalo', variants: [{ id: 2001, title: 'Default Title', price: 0, available: true }] },
  // COMPRABLE (alta): variante de $1.
  {
    handle: 'llavero-promo',
    title: 'Llavero promocional',
    variants: [
      { id: 3001, title: 'Azul', price: 4500, available: true },
      { id: 3002, title: 'Rojo', price: 100, available: true },
    ],
  },
  // COMPRABLE (media): TESTER solo en etiquetas, precio normal.
  { handle: 'perfume-30ml', title: 'Perfume floral 30 ml', tags: ['tester', 'interno'], variants: [{ id: 3501, title: 'Default Title', price: 35000, available: true }] },
  // COMPRABLE (crítica): oculto del catálogo, se encuentra por buscador, sin precio visible.
  { handle: 'bonificacion-interna', title: 'Bonificación interna', oculto: true, sinPrecio: true, variants: [{ id: 3601, title: 'Default Title', price: 0, available: true }] },
  // COMPRABLE (media): oculto; el buscador enlaza el handle viejo, que redirige a este.
  { handle: 'kit-prueba', title: 'Kit de prueba', oculto: true, variants: [{ id: 3701, title: 'Default Title', price: 50000, available: true }] },
  // REVISAR A MANO: entra al carrito pero falla la captura del carrito.
  { handle: 'regalo-sorpresa', title: 'Regalo sorpresa', sinNombreEnCarrito: true, variants: [{ id: 3801, title: 'Default Title', price: 0, available: true }] },
  // REVISAR A MANO (error): la página responde HTTP 500.
  { handle: 'muestra-rota', title: 'Muestra rota', paginaRota: true, variants: [{ id: 3901, title: 'Default Title', price: 0, available: true }] },
  // COMPRABLE solo en escritorio: en móvil el botón está oculto.
  { handle: 'regalo-bienvenida', title: 'Regalo de bienvenida', soloEscritorio: true, variants: [{ id: 3951, title: 'Default Title', price: 0, available: true }] },
  // VISIBLE PERO NO COMPRABLE: $0 agotado (botón deshabilitado).
  { handle: 'muestra-crema', title: 'Muestra de crema', variants: [{ id: 4001, title: 'Default Title', price: 0, available: false }] },
  // VISIBLE PERO NO COMPRABLE: $0, la tienda rechaza agregarlo.
  { handle: 'tarjeta-cero', title: 'Tarjeta sin valor', rechazarAlAgregar: true, variants: [{ id: 5001, title: 'Default Title', price: 0, available: true }] },
  // OFERTAS (revisión de promesas). Coincide: 40% y sello "-40%".
  { handle: 'vestido-oferta', title: 'Vestido de fiesta', sello: '-40%', variants: [{ id: 6001, title: 'Default Title', price: 60000, compare_at_price: 100000, available: true }] },
  // No coincide: el sello dice 30% y el descuento real es 10%.
  { handle: 'bolsa-oferta', title: 'Bolsa de piel', sello: 'Ahorra 30%', variants: [{ id: 6101, title: 'Default Title', price: 45000, compare_at_price: 50000, available: true }] },
  // No coincide: la página muestra otro precio que el catálogo.
  { handle: 'lentes-oferta', title: 'Lentes de sol', precioPagina: 85000, variants: [{ id: 6201, title: 'Default Title', price: 80000, compare_at_price: 100000, available: true }] },
];

/** Handles viejos que la tienda redirige (como hace Shopify al cambiar un handle). */
const REDIRECCIONES: Record<string, string> = { 'kit-prueba-viejo': 'kit-prueba' };

/** Lo que muestra el buscador. Incluye un resultado viejo que ya no existe (404). */
const INDICE_BUSQUEDA: { handle: string; title: string }[] = [
  ...PRODUCTOS.filter((p) => p.handle !== 'kit-prueba').map(({ handle, title }) => ({ handle, title })),
  { handle: 'kit-prueba-viejo', title: 'Kit de prueba' },
  { handle: 'regalo-corporativo', title: 'Regalo corporativo' },
];

export type ModoTienda = 'normal' | 'captcha' | 'limite' | 'no-shopify';

export interface OpcionesTienda {
  puerto?: number;
  modo?: ModoTienda;
  /** Códigos HTTP forzados para fuentes de candidatos. */
  fallas?: { catalogo?: number; buscador?: number; /** Responde 429 al abrir la página de este producto. */ bloquearProducto?: string };
  /** Agrega N productos extra "Muestra N" de $0 al catálogo. */
  extra?: number;
  /** /products.json devuelve como máximo N por página aunque se pidan 250 (Shopify a veces da 249 y sigue). */
  porPagina?: number;
  /** Tema sin formulario /cart/add: el botón agrega por JavaScript (la herramienta no lo reconoce). */
  sinFormulario?: boolean;
}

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
const normalizar = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function plantilla(titulo: string, cuerpo: string) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(titulo)} – Tienda Ejemplo</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;color:#222}
header{background:#1d2939;color:#fff;padding:12px 20px;display:flex;justify-content:space-between;gap:12px}
header a{color:#fff}
main{max-width:960px;margin:auto;padding:20px;display:grid;gap:24px;grid-template-columns:1fr 1fr}
.foto{aspect-ratio:1;background:linear-gradient(135deg,#e0e7ff,#fce7f3);border-radius:8px}
.price{font-size:22px;font-weight:600}
button{padding:14px 20px;font-size:16px;border:0;border-radius:6px;background:#111;color:#fff;width:100%;margin-top:10px}
button[disabled]{background:#999}
.pago{background:#5a31f4}
table{width:100%;border-collapse:collapse}td{padding:8px;border-bottom:1px solid #ddd}
@media (max-width:700px){main{grid-template-columns:1fr}.solo-escritorio{display:none}}
</style></head><body><header><a href="/">Tienda Ejemplo</a><form action="/search"><input name="q" placeholder="Buscar" aria-label="Buscar"></form><a href="/cart">Carrito</a></header>${cuerpo}</body></html>`;
}

function paginaProducto(p: Producto, idVariante?: number, sinFormulario = false) {
  const v = p.variants.find((x) => x.id === idVariante) ?? p.variants[0];
  const opciones =
    p.variants.length > 1
      ? `<label>Color <select name="id">${p.variants.map((x) => `<option value="${x.id}"${x.id === v.id ? ' selected' : ''}>${esc(x.title)}</option>`).join('')}</select></label>`
      : `<input type="hidden" name="id" value="${v.id}">`;
  return plantilla(
    p.title,
    `<main><div class="foto"></div><div><h1>${esc(p.title)}</h1>${
      p.sinPrecio
        ? ''
        : `<p class="price"><span class="price-item--sale">${precio(p.precioPagina ?? v.price)}</span>${v.compare_at_price ? ` <s class="price-item--regular">${precio(v.compare_at_price)}</s>` : ''}</p>`
    }${p.sello ? `<span class="badge">${esc(p.sello)}</span>` : ''}
<form method="post" action="${sinFormulario ? '/x/agregar' : '/cart/add'}">${opciones}<input type="hidden" name="quantity" value="1">
<button type="submit" name="add"${p.soloEscritorio ? ' class="solo-escritorio"' : ''}${v.available ? '' : ' disabled'}>${v.available ? 'Agregar al carrito' : 'Agotado'}</button></form>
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

export function iniciarTienda(opciones: OpcionesTienda = {}): Promise<TiendaEjemplo> {
  const modo = opciones.modo ?? 'normal';
  const PRODUCTOS_TIENDA: Producto[] = [
    ...PRODUCTOS,
    ...Array.from({ length: opciones.extra ?? 0 }, (_, i) => ({
      handle: `muestra-extra-${i + 1}`,
      title: `Muestra extra ${i + 1}`,
      variants: [{ id: 90000 + i, title: 'Default Title', price: 0, available: true }],
    })),
  ];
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
    const redirigir = (a: string) => enviar(301, 'text/plain', '', { Location: a });

    if (modo === 'no-shopify') {
      if (u.pathname === '/') return html(plantilla('Otra plataforma', '<main><h1>Tienda en otra plataforma</h1></main>'));
      return html(plantilla('No encontrado', '<main><h1>404</h1></main>'), 404);
    }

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

    const buscar = (h: string) => PRODUCTOS_TIENDA.find((p) => p.handle === h);
    const variante = (id: number) => {
      for (const p of PRODUCTOS_TIENDA) for (const v of p.variants) if (v.id === id) return { p, v };
    };
    const cartJs = () => {
      const items = [...carrito].map(([id, cantidad]) => {
        const { p, v } = variante(id)!;
        return { variant_id: id, product_title: p.title, variant_title: p.variants.length > 1 ? v.title : null, price: v.price, final_line_price: v.price * cantidad, quantity: cantidad };
      });
      return { token, item_count: items.reduce((a, i) => a + i.quantity, 0), currency: 'MXN', total_price: items.reduce((a, i) => a + i.final_line_price, 0), items };
    };
    const comoJson = (p: Producto) => ({ handle: p.handle, title: p.title, tags: p.tags ?? [], type: p.product_type ?? '', variants: p.variants });

    let m: RegExpExecArray | null;
    if (opciones.fallas?.bloquearProducto && u.pathname === `/products/${opciones.fallas.bloquearProducto}`) return enviar(429, 'text/plain', 'Too Many Requests');
    if (u.pathname === '/products.json' && opciones.fallas?.catalogo) return enviar(opciones.fallas.catalogo, 'text/plain', 'Error');
    if (u.pathname === '/search' && opciones.fallas?.buscador) return html(plantilla('Error', '<main><h1>Error</h1></main>'), opciones.fallas.buscador);
    if (u.pathname === '/products.json') {
      // Paginado como Shopify: limit (máx. 250) y page.
      const limite = Math.min(Number(u.searchParams.get('limit') ?? 30), 250, opciones.porPagina ?? 250);
      const pagina = Number(u.searchParams.get('page') ?? 1);
      const visibles = PRODUCTOS_TIENDA.filter((p) => !p.oculto).slice((pagina - 1) * limite, pagina * limite);
      return json({
        products: visibles.map((p) => ({
          handle: p.handle,
          title: p.title,
          tags: p.tags ?? [],
          product_type: p.product_type ?? '',
          variants: p.variants.map((v) => ({ ...v, price: (v.price / 100).toFixed(2), compare_at_price: v.compare_at_price ? (v.compare_at_price / 100).toFixed(2) : null })),
        })),
      });
    }
    if ((m = /^\/products\/([^/]+?)(\.js)?$/.exec(u.pathname)) && REDIRECCIONES[m[1]])
      return redirigir(`/products/${REDIRECCIONES[m[1]]}${m[2] ?? ''}${u.search}`);
    if ((m = /^\/products\/([^/]+)\.js$/.exec(u.pathname))) {
      const p = buscar(m[1]);
      return p ? json(comoJson(p)) : json({ status: 404, description: 'Not Found' }, 404);
    }
    if ((m = /^\/products\/([^/]+)$/.exec(u.pathname))) {
      const p = buscar(m[1]);
      if (p?.paginaRota) return html(plantilla('Error', '<main><h1>Error interno</h1></main>'), 500);
      return p ? html(paginaProducto(p, Number(u.searchParams.get('variant')) || undefined, opciones.sinFormulario)) : html(plantilla('No encontrado', '<main><h1>404</h1></main>'), 404);
    }
    if (u.pathname === '/search') {
      const q = normalizar(u.searchParams.get('q') ?? '').replace(/s$/, '');
      const res = q ? INDICE_BUSQUEDA.filter((p) => normalizar(p.title).includes(q)) : [];
      return html(
        plantilla(
          'Búsqueda',
          `<main><div><h1>Resultados para “${esc(u.searchParams.get('q') ?? '')}”</h1>${
            res.length ? `<ul>${res.map((p) => `<li><a href="/products/${p.handle}">${esc(p.title)}</a></li>`).join('')}</ul>` : '<p>Sin resultados.</p>'
          }</div></main>`,
        ),
      );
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
      const filas = c.items.map((i) => `<tr><td>${esc(variante(i.variant_id)!.p.sinNombreEnCarrito ? 'Artículo' : i.product_title)}${i.variant_title ? ` – ${esc(i.variant_title)}` : ''}</td><td>${i.quantity}</td><td>${precio(i.final_line_price)}</td></tr>`).join('');
      return html(plantilla('Carrito', `<main><div><h1>Carrito</h1>${c.item_count ? `<table>${filas}</table><p>Total: ${precio(c.total_price)}</p><form method="post" action="/cart"><button class="pago" name="checkout">Pagar</button></form>` : '<p>Tu carrito está vacío.</p>'}</div></main>`));
    }
    if (u.pathname === '/policies/shipping-policy')
      return html(plantilla('Política de envío', '<main><div><h1>Política de envío</h1><p>Envío gratis en pedidos desde $1,500.00 MXN. Entrega de 3 a 5 días hábiles.</p></div></main>'));
    if (u.pathname === '/pages/promociones')
      return html(plantilla('Promociones', '<main><div><h1>Términos de promociones</h1><p>Los descuentos aplican sobre el precio anterior publicado.</p></div></main>'));
    if (u.pathname === '/')
      return html(plantilla('Inicio', `<div class="announcement-bar">Envío gratis en compras mayores a $999 | Hasta 70% de descuento</div><main><div><h1>Productos</h1><ul>${PRODUCTOS_TIENDA.filter((p) => !p.oculto).map((p) => `<li><a href="/products/${p.handle}">${esc(p.title)}</a></li>`).join('')}</ul></div></main><footer><a href="/pages/promociones">Promociones</a> · <a href="/policies/shipping-policy">Envíos</a></footer>`));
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
        cerrar: () =>
          new Promise((fin) => {
            servidor.closeAllConnections();
            servidor.close(() => fin());
          }),
      });
    });
  });
}

// Uso directo: npm run tienda-ejemplo -- [puerto]
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const t = await iniciarTienda({ puerto: Number(process.argv[2] ?? 4010) });
  console.log(`Tienda de ejemplo en ${t.url} (Ctrl+C para salir)`);
}
