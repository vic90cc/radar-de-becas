import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { cargarConfiguracion, PAUSA_MINIMA_REMOTA_MS } from '../src/config.ts';
import { revisarTienda, validarHallazgo, type ResultadoRevision } from '../src/ejecutar.ts';
import { cambiarEstado, leerEjecucion } from '../src/hallazgos.ts';
import { generarReporte } from '../src/reporte.ts';
import { buscarPalabras, productosInternos } from '../src/revisiones/productos-internos.ts';
import { Ritmo } from '../src/ritmo.ts';
import { esSolicitudDePago, NoEsShopify, Sesion } from '../src/sesion.ts';
import type { Hallazgo } from '../src/tipos.ts';
import { iniciarTienda, type ModoTienda, type TiendaEjemplo } from '../tienda-ejemplo/servidor.ts';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = path.join(aqui, '../tienda-ejemplo/config-ejemplo.json');
const PAUSA = 250;

async function correr(tienda: TiendaEjemplo, carpeta: string): Promise<ResultadoRevision> {
  const config = await cargarConfiguracion(CONFIG, tienda.url);
  config.ritmo = { pausaMinMs: PAUSA, variacionMs: 30 };
  return revisarTienda({
    url: tienda.url,
    config,
    revisiones: [productosInternos],
    dispositivos: ['móvil', 'escritorio'],
    carpetaSalida: carpeta,
    log: () => {},
  });
}

async function conTienda<T>(modo: ModoTienda, fn: (t: TiendaEjemplo) => Promise<T>): Promise<T> {
  const t = await iniciarTienda({ modo });
  try {
    return await fn(t);
  } finally {
    await t.cerrar();
  }
}

const temporal = () => mkdtemp(path.join(tmpdir(), 'qa-'));

describe('Detección de plataforma', () => {
  test('si /cart.js no es de Shopify, avisa y termina sin tocar nada más', () =>
    conTienda('no-shopify', async (tienda) => {
      const salida = await temporal();
      await assert.rejects(correr(tienda, salida), (e: Error) => {
        assert.ok(e instanceof NoEsShopify);
        assert.match(e.message, /no parece Shopify.*\/cart\.js.*HTTP 404/);
        return true;
      });
      assert.deepEqual(tienda.solicitudes.map((s) => s.ruta), ['/cart.js'], 'solo consultó /cart.js');
      assert.deepEqual(await readdir(salida), [], 'no creó carpeta de resultados');
    }));
});

describe('Revisión "productos-internos" contra la tienda de ejemplo', () => {
  let tienda: TiendaEjemplo;
  let r: ResultadoRevision;
  const de = (disp: string) => r.ejecucion.clasificaciones.filter((c) => c.dispositivo === disp);
  const hallazgo = (disp: string, producto: string) =>
    r.ejecucion.hallazgos.find((h) => h.dispositivo === disp && h.titulo.endsWith(producto)) as Hallazgo;

  before(async () => {
    tienda = await iniciarTienda();
    r = await correr(tienda, await temporal());
  });
  after(() => tienda.cerrar());

  test('clasifica cada producto igual en móvil y escritorio', () => {
    const esperado = [
      'Bonificación interna|comprable',
      'Calcetas de regalo|comprable',
      'Kit de prueba|comprable',
      'Llavero promocional (Rojo)|comprable',
      'Muestra de crema|visible pero no comprable',
      'Perfume floral 30 ml|comprable',
      'Tarjeta sin valor|visible pero no comprable',
    ];
    for (const d of ['móvil', 'escritorio']) {
      assert.deepEqual(de(d).map((c) => `${c.producto}|${c.clasificacion}`).sort(), esperado, d);
    }
  });

  test('descarta sin abrir: falso positivo, producto normal y resultado del buscador que ya no existe', () => {
    const sinAbrir = r.ejecucion.clasificaciones.filter((c) => !c.dispositivo);
    assert.deepEqual(sinAbrir.map((c) => c.clasificacion), ['descartado', 'descartado', 'descartado']);
    const motivo = (p: string) => sinAbrir.find((c) => c.producto === p)?.motivo ?? '';
    assert.match(motivo('Chamarra a prueba de agua'), /frase excluida/);
    assert.match(motivo('Camiseta básica'), /supera el umbral/);
    assert.match(motivo('regalo-corporativo'), /HTTP 404.*buscador "REGALO"/);
    const abiertas = tienda.solicitudes.filter((s) => s.metodo === 'GET' && /^\/products\/[^.?]+(\?|$)/.test(s.ruta)).map((s) => s.ruta);
    assert.ok(!abiertas.some((x) => /chamarra|camiseta|regalo-corporativo/.test(x)), abiertas.join(', '));
  });

  test('severidad según precio en carrito o palabra clave', () => {
    const sev = (p: string) => hallazgo('móvil', p).severidad;
    assert.equal(sev('Calcetas de regalo'), 'crítica');
    assert.equal(sev('Bonificación interna'), 'crítica');
    assert.equal(sev('Llavero promocional (Rojo)'), 'alta');
    assert.equal(sev('Perfume floral 30 ml'), 'media');
    assert.equal(sev('Kit de prueba'), 'media');
    assert.equal(sev('Muestra de crema'), 'baja');
  });

  test('encuentra lo oculto por el buscador y une orígenes repetidos', () => {
    const bonif = hallazgo('móvil', 'Bonificación interna');
    assert.match(bonif.origen, /^Encontrado en: buscador "BONIFICACIÓN"\./);
    assert.match(bonif.pasos[0], /^Buscar "BONIFICACIÓN" en el buscador/);
    assert.match(hallazgo('móvil', 'Calcetas de regalo').origen, /catálogo \(\/products\.json\), buscador "REGALO"/);
    assert.match(hallazgo('móvil', 'Perfume floral 30 ml').origen, /palabra "TESTER" en etiquetas/);
  });

  test('guarda la URL final tras redirecciones', () => {
    const kit = hallazgo('escritorio', 'Kit de prueba');
    assert.equal(kit.url, `${tienda.url}products/kit-prueba-viejo`);
    assert.equal(kit.urlFinal, `${tienda.url}products/kit-prueba`);
    assert.ok(kit.pasos.includes(`La tienda redirige a ${tienda.url}products/kit-prueba.`));
  });

  test('anota el precio visible, o que no hay', () => {
    assert.equal(hallazgo('móvil', 'Calcetas de regalo').precioVisible, '$0.00 MXN');
    assert.equal(hallazgo('móvil', 'Llavero promocional (Rojo)').precioVisible, '$1.00 MXN');
    assert.equal(hallazgo('móvil', 'Bonificación interna').precioVisible, null);
  });

  test('"comprable" siempre trae captura del producto y del carrito; los demás, del producto', async () => {
    for (const h of r.ejecucion.hallazgos) {
      const tipos = h.capturas.map((c) => c.tipo);
      assert.deepEqual(tipos, h.clasificacion === 'comprable' ? ['producto', 'carrito'] : ['producto'], h.id);
      for (const c of h.capturas) {
        const png = await readFile(path.join(r.carpeta, c.archivo));
        assert.equal(png.subarray(1, 4).toString(), 'PNG', c.archivo);
      }
    }
  });

  test('cada hallazgo tiene URL, URL final, fecha, pasos, esperado, actual y estado "por verificar"', async () => {
    assert.equal(r.ejecucion.hallazgos.length, 14);
    for (const h of r.ejecucion.hallazgos) {
      assert.equal(h.estado, 'por verificar');
      assert.match(h.id, /^H-\d{3}$/);
      assert.ok(h.url.startsWith(tienda.url) && h.urlFinal.startsWith(tienda.url));
      assert.ok(!Number.isNaN(Date.parse(h.fecha)));
      assert.ok(h.pasos.length >= 3 && h.esperado && h.actual && h.origen);
    }
    assert.deepEqual(await leerEjecucion(r.carpeta), r.ejecucion, 'lo guardado coincide con lo devuelto');
  });

  test('nunca toca rutas de pago y deja el carrito vacío', () => {
    assert.deepEqual(tienda.visitasPago, []);
    for (const [, carrito] of tienda.carritos) assert.equal(carrito.size, 0);
    assert.deepEqual(r.ejecucion.carritoVaciado, { móvil: true, escritorio: true });
  });

  test('respeta el ritmo: como máximo una acción (más su redirección) por pausa', () => {
    const t = tienda.solicitudes.map((s) => s.t);
    for (let i = 0; i + 2 < t.length; i++) {
      assert.ok(t[i + 2] - t[i] >= PAUSA - 20, `tres solicitudes en ${t[i + 2] - t[i]} ms cerca de ${tienda.solicitudes[i].ruta}`);
    }
  });

  test('solo los aprobados (y con evidencia) llegan al reporte HTML y PDF, en español', async () => {
    const calcetas = hallazgo('móvil', 'Calcetas de regalo');
    const kit = hallazgo('escritorio', 'Kit de prueba');
    const muestra = hallazgo('móvil', 'Muestra de crema');
    const llavero = hallazgo('móvil', 'Llavero promocional (Rojo)');
    await cambiarEstado(r.carpeta, [calcetas.id, kit.id, muestra.id, llavero.id], 'aprobado');
    await cambiarEstado(r.carpeta, [hallazgo('escritorio', 'Calcetas de regalo').id], 'descartado');

    // Simula un "comprable" aprobado al que le falta la captura del carrito: no debe salir.
    const ej = await leerEjecucion(r.carpeta);
    ej.hallazgos.find((h) => h.id === llavero.id)!.capturas = ej.hallazgos.find((h) => h.id === llavero.id)!.capturas.filter((c) => c.tipo !== 'carrito');
    await writeFile(path.join(r.carpeta, 'hallazgos.json'), JSON.stringify(ej));

    const rep = await generarReporte(r.carpeta);
    assert.equal(rep.aprobados, 3);
    const html = await readFile(rep.html, 'utf8');
    assert.equal((html.match(/<article/g) ?? []).length, 3);
    for (const h of [calcetas, kit, muestra]) assert.ok(html.includes(`id="${h.id}"`), h.id);
    assert.ok(!html.includes(`id="${llavero.id}"`), 'comprable sin captura del carrito excluido');
    assert.match(html, /<html lang="es">/);
    for (const t of ['Reporte de calidad de la tienda', 'Agencia Demo', 'Cómo se encontró', 'Precio visible', 'URL final', 'Pasos para reproducir', 'Resultado esperado', 'Resultado actual', 'Visible pero no comprable', 'Carrito en escritorio con el producto agregado'])
      assert.ok(html.includes(t), t);
    assert.match(html, /data:image\/svg\+xml;base64,/, 'logo incrustado');
    const pdf = await readFile(rep.pdf);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok((await stat(rep.pdf)).size > 10_000);
  });
});

describe('Reglas y límites', () => {
  test('nunca se guarda un "comprable" sin captura del carrito', () => {
    const base = {
      revision: 'x', titulo: 't', severidad: 'alta', clasificacion: 'comprable', dispositivo: 'móvil', url: 'u', urlFinal: 'u',
      origen: 'o', precioVisible: null, esperado: 'e', actual: 'a',
    } as const;
    assert.throws(() => validarHallazgo({ ...base, pasos: [], capturas: [{ tipo: 'producto', descripcion: 'p', buffer: Buffer.from('x') }] }), /sin captura del carrito/);
    assert.doesNotThrow(() => validarHallazgo({ ...base, pasos: [], capturas: [{ tipo: 'carrito', descripcion: 'c', buffer: Buffer.from('x') }] }));
  });

  test('palabras clave: sin acentos, plurales, etiquetas y exclusiones', () => {
    const P = ['REGALO', 'BONIFICACIÓN', 'TESTER', 'MUESTRA', 'PRUEBA'];
    const X = ['a prueba de'];
    const v = (title: string, extra: object = {}) => buscarPalabras({ title, handle: 'h', variants: [], ...extra }, P, X);
    assert.deepEqual(v('Bonificacion especial').validas, ['palabra "BONIFICACIÓN" en título']);
    assert.deepEqual(v('Muestras gratis').validas, ['palabra "MUESTRA" en título']);
    assert.deepEqual(v('Bonificaciones').validas, ['palabra "BONIFICACIÓN" en título']);
    assert.deepEqual(v('Perfume', { tags: ['Tester'] }).validas, ['palabra "TESTER" en etiquetas']);
    assert.deepEqual(v('Reloj a prueba de agua'), { validas: [], excluidas: ['PRUEBA'] });
    assert.deepEqual(v('Kit de prueba a prueba de agua').validas, ['palabra "PRUEBA" en título']);
    assert.deepEqual(v('Muestrario de telas').validas, [], 'no confunde palabras más largas');
    assert.deepEqual(v('Regalado').validas, []);
  });

  test('se detiene ante un CAPTCHA sin intentar evadirlo y vacía el carrito', () =>
    conTienda('captcha', async (tienda) => {
      const r = await correr(tienda, await temporal());
      assert.match(r.bloqueo?.message ?? '', /CAPTCHA/);
      assert.deepEqual(r.ejecucion.hallazgos, []);
      const paginas = tienda.solicitudes.filter((s) => s.metodo === 'GET' && !/\.js(on)?(\?|$)/.test(s.ruta));
      assert.equal(paginas.length, 1, 'tras el CAPTCHA no abre ninguna otra página');
      assert.equal(r.ejecucion.carritoVaciado.móvil, true);
      assert.equal(r.ejecucion.carritoVaciado.escritorio, undefined, 'no sigue con escritorio');
      assert.deepEqual(tienda.visitasPago, []);
    }));

  test('se detiene ante HTTP 429 (límite de tráfico)', () =>
    conTienda('limite', async (tienda) => {
      const r = await correr(tienda, await temporal());
      assert.match(r.bloqueo?.message ?? '', /HTTP 429/);
      assert.ok(tienda.solicitudes.length <= 6, `hizo ${tienda.solicitudes.length} solicitudes`);
    }));

  test('el navegador bloquea "Comprar ahora" y "Pagar" aunque alguien los pulse', () =>
    conTienda('normal', async (tienda) => {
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
      }
    }));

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
