import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargarConfiguracion, PAUSA_MINIMA_REMOTA_MS } from '../src/config.ts';
import { revisarTienda, type ResultadoRevision } from '../src/ejecutar.ts';
import { cambiarEstado, leerEjecucion } from '../src/hallazgos.ts';
import { generarReporte } from '../src/reporte.ts';
import { precioMinimo } from '../src/revisiones/precio-minimo.ts';
import { esSolicitudDePago, Sesion } from '../src/sesion.ts';
import { Ritmo } from '../src/ritmo.ts';
import { chromium } from 'playwright';
import { iniciarTienda, type TiendaEjemplo } from '../tienda-ejemplo/servidor.ts';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = path.join(aqui, '../tienda-ejemplo/config-ejemplo.json');
const PAUSA = 300;

async function correr(tienda: TiendaEjemplo, carpeta: string): Promise<ResultadoRevision> {
  const config = await cargarConfiguracion(CONFIG, tienda.url);
  config.ritmo = { pausaMinMs: PAUSA, variacionMs: 50 };
  return revisarTienda({
    url: tienda.url,
    config,
    revisiones: [precioMinimo],
    dispositivos: ['móvil', 'escritorio'],
    carpetaSalida: carpeta,
    log: () => {},
  });
}

describe('Revisión "precio-minimo" contra la tienda de ejemplo', () => {
  let tienda: TiendaEjemplo;
  let r: ResultadoRevision;

  before(async () => {
    tienda = await iniciarTienda();
    r = await correr(tienda, await mkdtemp(path.join(tmpdir(), 'qa-')));
  });
  after(() => tienda.cerrar());

  test('encuentra exactamente los dos errores sembrados, en móvil y escritorio', () => {
    const vistos = r.ejecucion.hallazgos.map((h) => `${h.dispositivo}|${h.severidad}|${h.titulo}`).sort();
    assert.deepEqual(vistos, [
      'escritorio|alta|Producto de $1.00 se puede agregar al carrito: Llavero promocional (Rojo)',
      'escritorio|crítica|Producto de $0.00 se puede agregar al carrito: Calcetas de regalo',
      'móvil|alta|Producto de $1.00 se puede agregar al carrito: Llavero promocional (Rojo)',
      'móvil|crítica|Producto de $0.00 se puede agregar al carrito: Calcetas de regalo',
    ]);
  });

  test('no marca el producto agotado ni el que la tienda rechaza', () => {
    const titulos = r.ejecucion.hallazgos.map((h) => h.titulo).join('\n');
    assert.doesNotMatch(titulos, /Muestra agotada|Tarjeta sin valor|Camiseta|Azul/);
  });

  test('cada hallazgo tiene todos los campos, estado "por verificar" y captura PNG', async () => {
    for (const h of r.ejecucion.hallazgos) {
      assert.equal(h.estado, 'por verificar');
      assert.match(h.id, /^H-\d{3}$/);
      assert.ok(h.url.startsWith(tienda.url) && h.url.includes('?variant='));
      assert.ok(h.pasos.length >= 3);
      assert.ok(h.esperado.length > 20 && h.actual.length > 20);
      assert.ok(!Number.isNaN(Date.parse(h.fecha)));
      const png = await readFile(path.join(r.carpeta, h.captura));
      assert.equal(png.subarray(1, 4).toString(), 'PNG');
    }
    assert.deepEqual(await leerEjecucion(r.carpeta), r.ejecucion, 'lo guardado coincide con lo devuelto');
  });

  test('nunca toca rutas de pago ni completa compras', () => {
    assert.deepEqual(tienda.visitasPago, []);
  });

  test('el carrito queda vacío al final en todas las sesiones', () => {
    for (const [, carrito] of tienda.carritos) assert.equal(carrito.size, 0);
    assert.deepEqual(r.ejecucion.carritoVaciado, { móvil: true, escritorio: true });
  });

  test('respeta el ritmo: como máximo una acción (más su redirección) por pausa', () => {
    const t = tienda.solicitudes.map((s) => s.t);
    for (let i = 0; i + 2 < t.length; i++) {
      assert.ok(t[i + 2] - t[i] >= PAUSA - 20, `tres solicitudes en ${t[i + 2] - t[i]} ms cerca de ${tienda.solicitudes[i].ruta}`);
    }
  });

  test('solo los aprobados llegan al reporte HTML y PDF, en español', async () => {
    const [a, b, c] = r.ejecucion.hallazgos;
    await cambiarEstado(r.carpeta, [a.id], 'aprobado', 'Confirmado');
    await cambiarEstado(r.carpeta, [b.id], 'descartado');
    const rep = await generarReporte(r.carpeta);
    assert.equal(rep.aprobados, 1);
    assert.equal(rep.pendientes, 2);

    const html = await readFile(rep.html, 'utf8');
    assert.match(html, /<html lang="es">/);
    assert.match(html, /Reporte de calidad de la tienda/);
    assert.match(html, /Agencia Demo/);
    assert.match(html, /data:image\/svg\+xml;base64,/, 'logo incrustado');
    assert.match(html, /Pasos para reproducir/);
    assert.match(html, /Resultado esperado/);
    assert.match(html, /Resultado actual/);
    assert.ok(html.includes(`id="${a.id}"`));
    assert.ok(!html.includes(`id="${b.id}"`), 'descartado excluido');
    assert.ok(!html.includes(`id="${c.id}"`), 'por verificar excluido');
    assert.equal((html.match(/<article/g) ?? []).length, 1);

    const pdf = await readFile(rep.pdf);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok((await stat(rep.pdf)).size > 10_000);
  });
});

describe('Límites de seguridad', () => {
  test('se detiene ante un CAPTCHA sin intentar evadirlo y vacía el carrito', async () => {
    const tienda = await iniciarTienda({ modo: 'captcha' });
    try {
      const r = await correr(tienda, await mkdtemp(path.join(tmpdir(), 'qa-')));
      assert.equal(r.bloqueo?.name, 'BloqueoDetectado');
      assert.match(r.bloqueo!.message, /CAPTCHA/);
      assert.deepEqual(r.ejecucion.hallazgos, []);
      // Tras el bloqueo solo hay una página HTML (la del CAPTCHA) y el vaciado final.
      const paginas = tienda.solicitudes.filter((s) => s.metodo === 'GET' && !/\.js(on)?(\?|$)/.test(s.ruta));
      assert.equal(paginas.length, 1);
      assert.equal(r.ejecucion.carritoVaciado.escritorio, undefined, 'no sigue con escritorio');
      assert.equal(r.ejecucion.carritoVaciado.móvil, true);
      assert.deepEqual(tienda.visitasPago, []);
    } finally {
      await tienda.cerrar();
    }
  });

  test('se detiene ante HTTP 429 (límite de tráfico)', async () => {
    const tienda = await iniciarTienda({ modo: 'limite' });
    try {
      const r = await correr(tienda, await mkdtemp(path.join(tmpdir(), 'qa-')));
      assert.match(r.bloqueo?.message ?? '', /HTTP 429/);
      assert.ok(tienda.solicitudes.length <= 6, `hizo ${tienda.solicitudes.length} solicitudes`);
    } finally {
      await tienda.cerrar();
    }
  });

  test('el navegador bloquea "Comprar ahora" y "Pagar" aunque alguien los pulse', async () => {
    const tienda = await iniciarTienda();
    const navegador = await chromium.launch();
    const bitacora: string[] = [];
    try {
      const s = await Sesion.abrir(navegador, 'escritorio', tienda.url, new Ritmo(0, 0), bitacora);
      await s.ir('/products/calcetas-regalo');
      await s.pagina.getByRole('button', { name: 'Comprar ahora' }).click();
      await s.ir('/products/calcetas-regalo');
      await s.clic(s.pagina.getByRole('button', { name: 'Agregar al carrito' }));
      await s.pagina.getByRole('button', { name: 'Pagar' }).click();
      await s.pagina.waitForTimeout(500);
      assert.deepEqual(tienda.visitasPago, []);
      assert.ok(bitacora.some((l) => l.includes('/checkouts/c/ejemplo')), bitacora.join('\n'));
      assert.ok(bitacora.some((l) => l.includes('POST') && l.endsWith('/cart')), bitacora.join('\n'));
      assert.equal(await s.vaciarCarrito(), true);
    } finally {
      await navegador.close();
      await tienda.cerrar();
    }
  });

  test('reconoce solicitudes de pago', () => {
    const si = [
      ['https://t.com/checkouts/c/abc', 'GET', null],
      ['https://t.com/checkout', 'GET', null],
      ['https://t.com/cart', 'POST', 'updates%5B%5D=1&checkout='],
      ['https://t.com/cart?checkout', 'GET', null],
      ['https://shop.app/pay', 'GET', null],
      ['https://pay.shopify.com/x', 'GET', null],
      ['https://www.paypal.com/sdk/js', 'GET', null],
    ] as const;
    const no = [
      ['https://t.com/cart', 'GET', null],
      ['https://t.com/cart/add', 'POST', 'id=1&quantity=1'],
      ['https://t.com/products/checkout-bag', 'GET', null],
      ['https://t.com/cart.js', 'GET', null],
    ] as const;
    for (const [u, m, c] of si) assert.equal(esSolicitudDePago(u, m, c), true, u);
    for (const [u, m, c] of no) assert.equal(esSolicitudDePago(u, m, c), false, u);
  });

  test('contra tiendas reales no permite bajar la pausa mínima', async () => {
    const remota = await cargarConfiguracion(CONFIG, 'https://ejemplo.myshopify.com');
    assert.equal(remota.ritmo.pausaMinMs, PAUSA_MINIMA_REMOTA_MS);
    const local = await cargarConfiguracion(CONFIG, 'http://127.0.0.1:4010');
    assert.equal(local.ritmo.pausaMinMs, 300);
  });
});
