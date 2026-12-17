import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { cargarConfiguracion, MAX_PRODUCTOS, PAUSA_MINIMA_REMOTA_MS } from '../src/config.ts';
import { resumenEjecucion, revisarTienda, validarHallazgo, type ResultadoRevision } from '../src/ejecutar.ts';
import { cambiarEstado, leerEjecucion } from '../src/hallazgos.ts';
import { generarReporte } from '../src/reporte.ts';
import { buscarPalabras, productosInternos } from '../src/revisiones/productos-internos.ts';
import { aCentavos, montosEn, montosEnvioGratis, porcentajesEn, promesas, type datosPromesas } from '../src/revisiones/promesas.ts';
import { Ritmo } from '../src/ritmo.ts';
import { esSolicitudDePago, NoEsShopify, Sesion } from '../src/sesion.ts';
import type { Dispositivo, Hallazgo, HallazgoNuevo } from '../src/tipos.ts';
import { iniciarTienda, type OpcionesTienda, type TiendaEjemplo } from '../tienda-ejemplo/servidor.ts';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.join(aqui, '..');
const CONFIG = path.join(RAIZ, 'tienda-ejemplo/config-ejemplo.json');
const PAUSA = 200;

async function correr(
  tienda: TiendaEjemplo,
  extra: { pausa?: number; dispositivos?: Dispositivo[] } = {},
): Promise<ResultadoRevision> {
  const config = await cargarConfiguracion(CONFIG, tienda.url);
  config.ritmo = { pausaMinMs: extra.pausa ?? PAUSA, variacionMs: 20 };
  return revisarTienda({
    url: tienda.url,
    config,
    revisiones: [productosInternos],
    dispositivos: extra.dispositivos ?? ['móvil', 'escritorio'],
    carpetaSalida: await temporal(),
    log: () => {},
  });
}

async function conTienda<T>(op: OpcionesTienda, fn: (t: TiendaEjemplo) => Promise<T>): Promise<T> {
  const t = await iniciarTienda(op);
  try {
    return await fn(t);
  } finally {
    await t.cerrar();
  }
}

const temporal = () => mkdtemp(path.join(tmpdir(), 'qa-'));
const porProducto = (r: ResultadoRevision, producto: string) => r.ejecucion.hallazgos.find((h) => h.titulo.endsWith(`: ${producto}`)) as Hallazgo;
/** Páginas de producto abiertas por las revisiones (sin contar el producto del control positivo). */
const paginasDeProducto = (t: TiendaEjemplo) =>
  new Set(
    t.solicitudes
      .filter((s) => s.metodo === 'GET' && /^\/products\/[^.?]+(\?|$)/.test(s.ruta))
      .map((s) => s.ruta.split('?')[0])
      .filter((r) => r !== '/products/camiseta-basica'),
  );

describe('Detección de plataforma', () => {
  test('si /cart.js no es de Shopify, avisa y termina sin tocar nada más', () =>
    conTienda({ modo: 'no-shopify' }, async (tienda) => {
      const salida = await temporal();
      const config = await cargarConfiguracion(CONFIG, tienda.url);
      await assert.rejects(
        revisarTienda({ url: tienda.url, config, revisiones: [productosInternos], dispositivos: ['móvil', 'escritorio'], carpetaSalida: salida, log: () => {} }),
        (e: Error) => e instanceof NoEsShopify && /no parece Shopify.*\/cart\.js.*HTTP 404/.test(e.message),
      );
      assert.deepEqual(tienda.solicitudes.map((s) => s.ruta), ['/cart.js'], 'solo consultó /cart.js');
      assert.deepEqual(await readdir(salida), [], 'no creó carpeta de resultados');
    }));
});

describe('Revisión completa en la tienda de ejemplo', () => {
  let tienda: TiendaEjemplo;
  let r: ResultadoRevision;

  before(async () => {
    tienda = await iniciarTienda();
    r = await correr(tienda);
  });
  after(() => tienda.cerrar());

  test('clasificación final por producto', () => {
    const vistos = r.ejecucion.clasificaciones.map((c) => `${c.producto}|${c.clasificacion}|${c.dispositivos.join('+')}`).sort();
    assert.deepEqual(vistos, [
      'Bolsa de piel|descartado|',
      'Bonificación interna|comprable|móvil+escritorio',
      'Calcetas de regalo|comprable|móvil+escritorio',
      'Camiseta básica|descartado|',
      'Chamarra a prueba de agua|descartado|',
      'Kit de prueba|revisar a mano|móvil+escritorio',
      'Lentes de sol|descartado|',
      'Llavero promocional (Rojo)|comprable|móvil+escritorio',
      'Muestra de crema|visible pero no comprable|móvil+escritorio',
      'Muestra rota|revisar a mano|móvil+escritorio',
      'Perfume floral 30 ml|revisar a mano|móvil+escritorio',
      'Regalo de bienvenida|comprable|escritorio',
      'Regalo sorpresa|revisar a mano|móvil+escritorio',
      'Tarjeta sin valor|visible pero no comprable|móvil+escritorio',
      'Vestido de fiesta|descartado|',
      'regalo-corporativo|descartado|',
    ]);
  });

  describe('Ajuste 1: "revisar a mano" para capturas fallidas, errores y dudas (nunca "descartado")', () => {
    test('captura del carrito fallida → revisar a mano con error, nunca comprable', () => {
      const h = porProducto(r, 'Regalo sorpresa');
      assert.equal(h.clasificacion, 'revisar a mano');
      assert.equal(h.severidad, null);
      assert.match(h.actual, /falló la captura del carrito.*el nombre del producto no aparece/);
      assert.ok(!h.capturas.some((c) => c.tipo === 'carrito'));
      assert.equal(r.ejecucion.clasificaciones.find((c) => c.producto === 'Regalo sorpresa')?.error, true);
    });

    test('página con HTTP 500 → revisar a mano con error', () => {
      const h = porProducto(r, 'Muestra rota');
      assert.equal(h.clasificacion, 'revisar a mano');
      assert.match(h.actual, /HTTP 500/);
      assert.ok(r.ejecucion.errores.some((e) => e.includes('muestra-rota')));
    });

    test('"descartado" solo se usa para no aplica, 404 o redirección fuera; nunca con error', () => {
      for (const c of r.ejecucion.clasificaciones.filter((x) => x.clasificacion === 'descartado')) {
        assert.ok(!c.error, c.producto);
        assert.match(c.motivo, /frase excluida|supera el umbral|HTTP 404|HTTP 410|redirige fuera/, c.producto);
      }
    });

    test('un error en un producto no detiene la revisión ni la cobertura', () => {
      assert.equal(r.ejecucion.cobertura.completa, true, r.ejecucion.cobertura.problemas.join('\n'));
      assert.equal(resumenEjecucion(r.ejecucion).productosRevisados, 10);
    });
  });

  describe('Ajuste 2: un solo hallazgo por producto con sus dispositivos', () => {
    test('no hay hallazgos repetidos por dispositivo', () => {
      const titulos = r.ejecucion.hallazgos.map((h) => h.titulo);
      assert.equal(titulos.length, 10);
      assert.equal(new Set(titulos).size, titulos.length);
    });

    test('indica los dispositivos y trae evidencia de cada uno', () => {
      const h = porProducto(r, 'Calcetas de regalo');
      assert.deepEqual(h.dispositivos, ['móvil', 'escritorio']);
      assert.deepEqual(h.capturas.map((c) => `${c.dispositivo}/${c.tipo}`), ['móvil/producto', 'móvil/carrito', 'escritorio/producto', 'escritorio/carrito']);
      assert.ok(h.pasos.some((p) => p.endsWith('en móvil y escritorio.')));
      assert.match(h.actual, /Ocurre en: móvil y escritorio\./);
      assert.deepEqual(h.diferencias, []);
    });

    test('si solo ocurre en un dispositivo, lo dice y explica la diferencia', () => {
      const h = porProducto(r, 'Regalo de bienvenida');
      assert.equal(h.clasificacion, 'comprable');
      assert.deepEqual(h.dispositivos, ['escritorio']);
      assert.equal(h.diferencias.length, 1);
      assert.match(h.diferencias[0], /^En móvil: visible pero no comprable\. .*no hay botón visible/);
      assert.ok(h.capturas.some((c) => c.dispositivo === 'escritorio' && c.tipo === 'carrito'));
    });

    test('las capturas existen y son PNG', async () => {
      for (const h of r.ejecucion.hallazgos)
        for (const c of h.capturas) {
          const png = await readFile(path.join(r.carpeta, c.archivo));
          assert.equal(png.subarray(1, 4).toString(), 'PNG', c.archivo);
        }
    });

    test('"comprable" exige captura del carrito en cada dispositivo donde ocurre', () => {
      const base: HallazgoNuevo = {
        revision: 'x', titulo: 't', severidad: 'alta', clasificacion: 'comprable', dispositivos: ['móvil', 'escritorio'], diferencias: [],
        url: 'u', urlFinal: 'u', origen: 'o', precioVisible: null, pasos: [], esperado: 'e', actual: 'a', capturas: [],
      };
      const carrito = (d: Dispositivo) => ({ tipo: 'carrito' as const, dispositivo: d, archivo: 'a.png', descripcion: 'c' });
      assert.throws(() => validarHallazgo({ ...base, capturas: [carrito('móvil')] }), /en escritorio sin captura del carrito/);
      assert.doesNotThrow(() => validarHallazgo({ ...base, capturas: [carrito('móvil'), carrito('escritorio')] }));
      assert.throws(() => validarHallazgo({ ...base, severidad: null, capturas: [carrito('móvil'), carrito('escritorio')] }), /sin severidad/);
    });
  });

  describe('Ajuste 3: solo palabra y precio mayor a $1 → revisar a mano, sin severidad', () => {
    test('aunque se pueda agregar al carrito', () => {
      for (const p of ['Perfume floral 30 ml', 'Kit de prueba']) {
        const h = porProducto(r, p);
        assert.equal(h.clasificacion, 'revisar a mano', p);
        assert.equal(h.severidad, null, p);
        assert.match(h.actual, /Solo coincide la palabra clave y el precio \(\$\d{3}\.00\) es mayor a \$1\.00\. Sí se pudo agregar/, p);
      }
    });

    test('palabra con precio bajo sí se clasifica normal', () => {
      assert.equal(porProducto(r, 'Calcetas de regalo').severidad, 'crítica');
      assert.equal(porProducto(r, 'Llavero promocional (Rojo)').severidad, 'alta');
      assert.equal(porProducto(r, 'Muestra de crema').severidad, 'baja');
    });
  });

  test('se mantienen: URL final tras redirección, búsqueda oculta, sin pago, carrito vacío y ritmo', () => {
    const kit = porProducto(r, 'Kit de prueba');
    assert.equal(kit.url, `${tienda.url}products/kit-prueba-viejo`);
    assert.equal(kit.urlFinal, `${tienda.url}products/kit-prueba`);
    assert.match(porProducto(r, 'Bonificación interna').origen, /^Encontrado en: buscador "BONIFICACIÓN"\./);
    assert.deepEqual(tienda.visitasPago, []);
    for (const [, carrito] of tienda.carritos) assert.equal(carrito.size, 0);
    assert.deepEqual(r.ejecucion.carritoVaciado, { móvil: true, escritorio: true });
    const t = tienda.solicitudes.map((s) => s.t);
    for (let i = 0; i + 2 < t.length; i++) assert.ok(t[i + 2] - t[i] >= PAUSA - 20, `tres solicitudes en ${t[i + 2] - t[i]} ms`);
  });

  test('reporte: solo aprobados con evidencia; "revisar a mano" sale sin severidad', async () => {
    const ids = ['Calcetas de regalo', 'Regalo de bienvenida', 'Perfume floral 30 ml'].map((p) => porProducto(r, p).id);
    const llavero = porProducto(r, 'Llavero promocional (Rojo)');
    await cambiarEstado(r.carpeta, [...ids, llavero.id], 'aprobado');
    // Un "comprable" aprobado al que le falta la captura del carrito en un dispositivo no debe salir.
    const ej = await leerEjecucion(r.carpeta);
    const l = ej.hallazgos.find((h) => h.id === llavero.id)!;
    l.capturas = l.capturas.filter((c) => !(c.tipo === 'carrito' && c.dispositivo === 'escritorio'));
    await writeFile(path.join(r.carpeta, 'hallazgos.json'), JSON.stringify(ej));

    const rep = await generarReporte(r.carpeta);
    assert.equal(rep.aprobados, 3);
    const html = await readFile(rep.html, 'utf8');
    for (const id of ids) assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(!html.includes(`id="${llavero.id}"`));
    for (const t of ['Sin severidad', 'Revisar a mano', 'Móvil y Escritorio', 'Diferencias', 'En móvil: visible pero no comprable']) assert.ok(html.includes(t), t);
    assert.ok(!html.includes('Cobertura incompleta'));
    assert.equal((await readFile(rep.pdf)).subarray(0, 5).toString(), '%PDF-');
    assert.ok((await stat(rep.pdf)).size > 10_000);
  });
});

describe('Ajuste 4: fallas del catálogo o del buscador → "cobertura incompleta"', () => {
  test('si /products.json falla, sigue con el buscador y marca cobertura incompleta', () =>
    conTienda({ fallas: { catalogo: 500 } }, async (tienda) => {
      const r = await correr(tienda, { dispositivos: ['escritorio'] });
      assert.equal(r.ejecucion.cobertura.completa, false);
      assert.match(r.ejecucion.cobertura.problemas.join('\n'), /catálogo \(\/products\.json\).*HTTP 500/);
      assert.ok(r.ejecucion.errores.length > 0);
      assert.ok(porProducto(r, 'Bonificación interna'), 'lo del buscador sí se revisa');
      assert.equal(resumenEjecucion(r.ejecucion).cobertura, 'cobertura incompleta');
    }));

  test('si fallan catálogo y buscador, nunca dice "sin hallazgos": dice cobertura incompleta', () =>
    conTienda({ fallas: { catalogo: 500, buscador: 503 } }, async (tienda) => {
      const salida = await temporal();
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--import', 'tsx', path.join(RAIZ, 'src/cli.ts'), 'revisar', '--url', tienda.url, '--config', CONFIG, '--salida', salida, '--dispositivos', 'escritorio'],
        { cwd: RAIZ },
      );
      assert.match(stdout, /Cobertura: +cobertura incompleta/);
      assert.match(stdout, /El buscador falló para "REGALO" \(HTTP 503\)/);
      assert.match(stdout, /COBERTURA ES INCOMPLETA: no se puede afirmar/);
      assert.doesNotMatch(stdout, /^\s*Sin hallazgos\.$/m);
      const [carpeta] = await readdir(salida);
      const ej = await leerEjecucion(path.join(salida, carpeta));
      assert.deepEqual(ej.hallazgos, []);
      assert.equal(ej.cobertura.completa, false);
    }));

  test('si el buscador bloquea (429), se detiene y marca cobertura incompleta', () =>
    conTienda({ fallas: { buscador: 429 } }, async (tienda) => {
      const r = await correr(tienda);
      assert.match(r.bloqueo?.message ?? '', /HTTP 429/);
      assert.equal(r.ejecucion.cobertura.completa, false);
      assert.match(r.ejecucion.cobertura.problemas.join('\n'), /No se revisó en escritorio/);
      assert.equal(paginasDeProducto(tienda).size, 0, 'no abrió ningún producto');
    }));
});

describe('Ajuste 5: máximo 20 productos y alto ante 429, bloqueo o CAPTCHA', () => {
  test(`abre como máximo ${MAX_PRODUCTOS} productos y lo anota en la cobertura`, () =>
    conTienda({ extra: 25 }, async (tienda) => {
      const config = await cargarConfiguracion(CONFIG, tienda.url);
      assert.equal(config.maxProductos, 20);
      const r = await correr(tienda, { dispositivos: ['escritorio'], pausa: 20 });
      const abiertas = [...paginasDeProducto(tienda)].filter((p) => p !== '/products/kit-prueba-viejo');
      assert.ok(abiertas.length <= MAX_PRODUCTOS, `abrió ${abiertas.length}`);
      assert.equal(resumenEjecucion(r.ejecucion).productosRevisados, MAX_PRODUCTOS);
      assert.match(r.ejecucion.cobertura.problemas.join('\n'), /Se encontraron \d+ candidatos y solo se revisaron 20/);
    }));

  test('la configuración no puede subir el límite por encima de 20', async () => {
    const archivo = path.join(await temporal(), 'c.json');
    await writeFile(archivo, JSON.stringify({ agencia: { nombre: 'A' }, maxProductos: 500 }));
    assert.equal((await cargarConfiguracion(archivo, 'https://x.com')).maxProductos, 20);
  });

  test('429 a mitad de la revisión: se detiene, une lo revisado y vacía el carrito', () =>
    conTienda({ fallas: { bloquearProducto: 'tarjeta-cero' } }, async (tienda) => {
      const r = await correr(tienda);
      assert.match(r.bloqueo?.message ?? '', /HTTP 429/);
      const tras = tienda.solicitudes.findIndex((s) => s.ruta.startsWith('/products/tarjeta-cero'));
      const despues = tienda.solicitudes.slice(tras + 1).map((s) => s.ruta);
      assert.deepEqual(despues, ['/cart/clear.js', '/cart.js'], 'después del 429 solo vacía el carrito');
      assert.equal(r.ejecucion.carritoVaciado.móvil, true);
      assert.equal(r.ejecucion.carritoVaciado.escritorio, undefined);
      const calcetas = porProducto(r, 'Calcetas de regalo');
      assert.deepEqual(calcetas.dispositivos, ['móvil']);
      assert.ok(calcetas.diferencias.includes('En escritorio: no se llegó a revisar.'));
      assert.ok(!porProducto(r, 'Tarjeta sin valor'));
      assert.equal(r.ejecucion.cobertura.completa, false);
    }));

  test('CAPTCHA: se detiene sin evadirlo y vacía el carrito', () =>
    conTienda({ modo: 'captcha' }, async (tienda) => {
      const r = await correr(tienda);
      assert.match(r.bloqueo?.message ?? '', /CAPTCHA/);
      assert.deepEqual(r.ejecucion.hallazgos, []);
      const paginas = tienda.solicitudes.filter((s) => s.metodo === 'GET' && !/\.js(on)?(\?|$)/.test(s.ruta));
      assert.equal(paginas.length, 1, 'tras el CAPTCHA no abre ninguna otra página');
      assert.equal(r.ejecucion.carritoVaciado.móvil, true);
      assert.equal(r.ejecucion.cobertura.completa, false);
    }));

  test('HTTP 429 al inicio: se detiene', () =>
    conTienda({ modo: 'limite' }, async (tienda) => {
      const r = await correr(tienda);
      assert.match(r.bloqueo?.message ?? '', /HTTP 429/);
      assert.ok(tienda.solicitudes.length <= 6, `hizo ${tienda.solicitudes.length} solicitudes`);
    }));

  test('contra tiendas reales la pausa mínima no baja de 2 s', async () => {
    assert.equal((await cargarConfiguracion(CONFIG, 'https://ejemplo.myshopify.com')).ritmo.pausaMinMs, PAUSA_MINIMA_REMOTA_MS);
    assert.equal((await cargarConfiguracion(CONFIG, 'http://127.0.0.1:4010')).ritmo.pausaMinMs, 300);
  });
});

describe('Reglas que se mantienen', () => {
  test('palabras clave: sin acentos, plurales, etiquetas y exclusiones', () => {
    const P = ['REGALO', 'BONIFICACIÓN', 'TESTER', 'MUESTRA', 'PRUEBA'];
    const X = ['a prueba de'];
    const v = (title: string, extra: object = {}) => buscarPalabras({ title, handle: 'h', variants: [], ...extra }, P, X);
    assert.deepEqual(v('Bonificacion especial').validas, ['palabra "BONIFICACIÓN" en título']);
    assert.deepEqual(v('Muestras gratis').validas, ['palabra "MUESTRA" en título']);
    assert.deepEqual(v('Perfume', { tags: ['Tester'] }).validas, ['palabra "TESTER" en etiquetas']);
    assert.deepEqual(v('Reloj a prueba de agua'), { validas: [], excluidas: ['PRUEBA'] });
    assert.deepEqual(v('Muestrario de telas').validas, []);
  });

  test('el navegador bloquea "Comprar ahora" y "Pagar" aunque alguien los pulse', () =>
    conTienda({}, async (tienda) => {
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
        assert.ok(bitacora.some((l) => l.includes('/checkouts/c/ejemplo')));
        assert.ok(bitacora.some((l) => l.includes('POST') && l.endsWith('/cart')));
        assert.equal(await s.vaciarCarrito(), true);
      } finally {
        await navegador.close();
      }
    }));

  test('reconoce solicitudes de pago', () => {
    for (const u of ['https://t.com/checkouts/c/abc', 'https://t.com/checkout', 'https://t.com/cart?checkout', 'https://shop.app/pay', 'https://pay.shopify.com/x'])
      assert.equal(esSolicitudDePago(u, 'GET', null), true, u);
    assert.equal(esSolicitudDePago('https://t.com/cart', 'POST', 'updates%5B%5D=1&checkout='), true);
    for (const u of ['https://t.com/cart', 'https://t.com/products/checkout-bag', 'https://t.com/cart.js'])
      assert.equal(esSolicitudDePago(u, 'GET', null), false, u);
    assert.equal(esSolicitudDePago('https://t.com/cart/add', 'POST', 'id=1&quantity=1'), false);
  });
});

describe('Control positivo y paginación', () => {
  test('control positivo: agrega un producto normal, lo confirma con /cart.js, toma captura y vacía', () =>
    conTienda({}, async (tienda) => {
      const r = await correr(tienda);
      const cp = r.ejecucion.controlPositivo!;
      assert.deepEqual(cp.map((c) => `${c.dispositivo}:${c.ok}:${c.handle}`), ['móvil:true:camiseta-basica', 'escritorio:true:camiseta-basica']);
      for (const c of cp) {
        assert.deepEqual(c.capturas.map((x) => x.tipo), ['control', 'carrito']);
        assert.equal(c.precioCarrito, 29900);
      }
      for (const [, carrito] of tienda.carritos) assert.equal(carrito.size, 0);
      assert.equal(resumenEjecucion(r.ejecucion).comprablesTexto, '4');
    }));

  test('si el control falla, la tienda queda en cobertura incompleta y nunca dice "0 comprables"', () =>
    conTienda({ sinFormulario: true }, async (tienda) => {
      const salida = await temporal();
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--import', 'tsx', path.join(RAIZ, 'src/cli.ts'), 'lote', '--config', CONFIG, '--salida', salida, '--dispositivos', 'escritorio', tienda.url],
        { cwd: RAIZ },
      );
      assert.match(stdout, /Control positivo falló en escritorio: No se pudo agregar el producto de control "Camiseta básica": no hay botón visible/);
      assert.match(stdout, /Comprables: +sin dato \(falló el control positivo\)/);
      assert.match(stdout, /\| escritorio: falló \| \d+ \| sin dato \(falló el control positivo\) \|/);
      assert.doesNotMatch(stdout, /Comprables: +0$/m);
      assert.match(stdout, /Cobertura: +cobertura incompleta/);
    }));

  test('una página del catálogo con menos de 250 no es la última: sigue hasta una página vacía', () =>
    conTienda({ porPagina: 6 }, async (tienda) => {
      const r = await correr(tienda, { dispositivos: ['escritorio'], pausa: 20 });
      const paginas = tienda.solicitudes.filter((s) => s.ruta.startsWith('/products.json')).map((s) => new URL(s.ruta, 'http://x').searchParams.get('page'));
      assert.deepEqual(paginas, ['1', '1', '2', '3', '4'], 'control (página 1) y catálogo hasta la página vacía');
      assert.ok(r.ejecucion.clasificaciones.some((c) => c.producto === 'Lentes de sol'), 'llegó a los productos de la página 3');
      assert.equal(r.ejecucion.cobertura.completa, true, r.ejecucion.cobertura.problemas.join('\n'));
    }));
});

describe('Revisión 2: promesas contra precio', () => {
  test('guarda inicio, ofertas y políticas; junta lo que no coincide como "revisar a mano" sin severidad', () =>
    conTienda({}, async (tienda) => {
      const config = await cargarConfiguracion(CONFIG, tienda.url);
      config.ritmo = { pausaMinMs: PAUSA, variacionMs: 20 };
      const r = await revisarTienda({ url: tienda.url, config, revisiones: [promesas], dispositivos: ['escritorio'], carpetaSalida: await temporal(), log: () => {} });
      const d = r.ejecucion.datos!.promesas as ReturnType<typeof datosPromesas>;
      assert.deepEqual(d.productos.map((p) => `${p.handle}:${p.descuento}`), ['vestido-oferta:40', 'lentes-oferta:20', 'bolsa-oferta:10']);
      assert.ok(d.politicas.some((p) => p.url.endsWith('/policies/shipping-policy') && p.texto.includes('$1,500.00')));
      assert.ok(d.politicas.some((p) => p.url.endsWith('/pages/promociones')));
      const vestido = d.productos[0].lecturas[0];
      assert.deepEqual([vestido.precioActualVisible, vestido.precioAnteriorVisible, vestido.sellos, vestido.diferencias], [60000, 100000, ['-40%'], []]);

      const h = (t: string) => r.ejecucion.hallazgos.find((x) => x.titulo.includes(t))!;
      assert.match(h('Bolsa de piel').diferencias.join(' '), /sello "Ahorra 30%" dice 30%, pero el descuento calculado es 10%/);
      assert.match(h('Lentes de sol').diferencias.join(' '), /Precio actual mostrado \$850\.00; en el catálogo es \$800\.00/);
      const inicio = h('promesas del inicio').diferencias.join(' ');
      assert.match(inicio, /hasta 70%; el mayor descuento en el catálogo leído es 40%/);
      assert.match(inicio, /envío gratis desde \$999\.00; la política dice: "Envío gratis en pedidos desde \$1,500\.00 MXN"/);
      assert.ok(!r.ejecucion.hallazgos.some((x) => x.titulo.includes('Vestido')), 'lo que coincide no genera hallazgo');
      for (const x of r.ejecucion.hallazgos) {
        assert.equal(x.clasificacion, 'revisar a mano');
        assert.equal(x.severidad, null);
        assert.ok(x.capturas.length > 0);
      }
      assert.equal(resumenEjecucion(r.ejecucion).comprablesTexto, 'no aplica (no se corrió productos-internos)');
      for (const [, carrito] of tienda.carritos) assert.equal(carrito.size, 0);
    }));

  test('lectura de montos y porcentajes', () => {
    assert.equal(aCentavos('$2,849.05'), 284905);
    assert.equal(aCentavos('$ 1.560,50'), 156050);
    assert.deepEqual(montosEn('Precio habitual $3,350.00 Precio de oferta $2,849.05'), [335000, 284905]);
    assert.deepEqual(porcentajesEn('Hasta 50% en skincare').map((p) => [p.porcentaje, p.hasta]), [[50, true]]);
    assert.deepEqual(montosEnvioGratis('Envío gratis en compras mayores a $999. Paga a meses'), [{ frase: 'Envío gratis en compras mayores a $999', montos: [99900] }]);
    assert.deepEqual(montosEnvioGratis('envío express gratis en compras +$999'), [{ frase: 'envío express gratis en compras +$999', montos: [99900] }]);
    assert.deepEqual(montosEnvioGratis('El envío base es de $199'), []);
    assert.deepEqual(porcentajesEn('elaborado 100% a mano'), []);
    assert.deepEqual(porcentajesEn('12.5% de descuento').map((p) => p.porcentaje), [12.5]);
  });
});
