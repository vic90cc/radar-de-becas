import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import type { Configuracion } from './config.ts';
import { guardarEjecucion } from './hallazgos.ts';
import type { Herramientas, Revision } from './revisiones/tipos.ts';
import { Ritmo } from './ritmo.ts';
import { BloqueoDetectado, Sesion } from './sesion.ts';
import { correrControl, elegirProductoControl, type ProductoControl } from './control.ts';
import type { Dispositivo, Ejecucion, HallazgoNuevo, TipoCaptura } from './tipos.ts';

export interface OpcionesRevision {
  url: string;
  config: Configuracion;
  revisiones: Revision<any>[];
  dispositivos: Dispositivo[];
  carpetaSalida: string;
  log?: (m: string) => void;
  /** Control positivo antes de revisar (por defecto sí). */
  control?: boolean;
}

export interface ResultadoRevision {
  carpeta: string;
  ejecucion: Ejecucion;
  bloqueo?: BloqueoDetectado;
}

function nombreCarpeta(url: string, inicio: Date) {
  const sello = inicio.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `${new URL(url).host.replace(/[^a-z0-9.-]/gi, '_')}-${sello}`;
}

const mensaje = (e: unknown) => ((e as Error)?.message ?? String(e)).split('\n')[0];

/** Regla dura: "comprable" exige captura del carrito en cada dispositivo donde ocurre. */
export function validarHallazgo(h: HallazgoNuevo): void {
  if (h.clasificacion !== 'comprable') return;
  if (h.dispositivos.length === 0) throw new Error(`Hallazgo "${h.titulo}" marcado como comprable sin dispositivo; no se guarda.`);
  for (const d of h.dispositivos)
    if (!h.capturas.some((c) => c.tipo === 'carrito' && c.dispositivo === d))
      throw new Error(`Hallazgo "${h.titulo}" marcado como comprable en ${d} sin captura del carrito; no se guarda.`);
  if (h.severidad === null) throw new Error(`Hallazgo comprable "${h.titulo}" sin severidad.`);
}

/**
 * 1. Confirma que la tienda es Shopify con /cart.js (si no, lanza NoEsShopify sin crear nada).
 * 2. Corre las revisiones en cada dispositivo, uno tras otro. Se detiene ante 429, bloqueo o CAPTCHA.
 * 3. Une los resultados de todos los dispositivos (aunque haya habido bloqueo); todo queda "por verificar".
 * 4. Pase lo que pase, vacía el carrito de cada sesión.
 */
export async function revisarTienda(op: OpcionesRevision): Promise<ResultadoRevision> {
  const log = op.log ?? ((m: string) => console.log(m));
  const inicio = new Date();
  const base = new URL(op.url).origin + '/';
  const ritmo = new Ritmo(op.config.ritmo.pausaMinMs, op.config.ritmo.variacionMs);
  const navegador = await chromium.launch();

  const ej: Ejecucion = {
    version: 3,
    tienda: base,
    plataforma: 'shopify',
    inicio: inicio.toISOString(),
    revisiones: op.revisiones.map((r) => r.id),
    dispositivos: op.dispositivos,
    agencia: op.config.agencia,
    bitacora: [],
    carritoVaciado: {},
    cobertura: { completa: true, problemas: [] },
    errores: [],
    clasificaciones: [],
    hallazgos: [],
    recursosFallidos: [],
  };
  if (op.control !== false) ej.controlPositivo = [];
  const anotar = (m: string) => {
    ej.bitacora.push(m);
    log(m);
  };
  const incompleta = (m: string) => {
    ej.cobertura.completa = false;
    if (!ej.cobertura.problemas.includes(m)) ej.cobertura.problemas.push(m);
    anotar(`Cobertura incompleta: ${m}`);
  };
  const herramientas = (prefijo: string): Herramientas => ({
    config: op.config,
    log: (m) => anotar(`${prefijo}${m}`),
    clasificar: (r) => ej.clasificaciones.push({ ...r, fecha: new Date().toISOString() }),
    coberturaIncompleta: incompleta,
    error: (m) => {
      ej.errores.push(m);
      anotar(`${prefijo}Error: ${m}`);
    },
  });

  let carpeta: string | undefined;
  let bloqueo: BloqueoDetectado | undefined;
  let contadorCapturas = 0;
  const preparados = new Map<string, unknown>();
  let eleccionControl: { producto?: ProductoControl; motivo?: string } | undefined;
  const guardarCaptura = async (buffer: Buffer, nombre: string, tipo: TipoCaptura, disp: Dispositivo) => {
    const limpio = nombre.replace(/[^a-z0-9-]/gi, '_').slice(0, 60);
    const archivo = path.join('capturas', `${String(++contadorCapturas).padStart(3, '0')}-${limpio}-${disp === 'móvil' ? 'movil' : 'escritorio'}-${tipo}.png`);
    await writeFile(path.join(carpeta!, archivo), buffer);
    return archivo;
  };

  try {
    for (const [i, dispositivo] of op.dispositivos.entries()) {
      if (bloqueo) {
        incompleta(`No se revisó en ${dispositivo} porque la revisión se detuvo por un bloqueo.`);
        continue;
      }
      const sesion = await Sesion.abrir(navegador, dispositivo, base, ritmo, ej.bitacora, ej.recursosFallidos);
      let esShopify = i > 0;
      const h = herramientas(`[${dispositivo}] `);
      try {
        if (i === 0) {
          // Detección de plataforma: si falla, se cierra todo sin crear carpeta ni tocar el carrito.
          await sesion.detectarShopify();
          esShopify = true;
          anotar(`Plataforma confirmada: Shopify (${sesion.url('/cart.js')}).`);
          carpeta = path.resolve(op.carpetaSalida, nombreCarpeta(base, inicio));
          await mkdir(path.join(carpeta, 'capturas'), { recursive: true });
        }
        anotar(`[${dispositivo}] Inicio. Pausa mínima entre acciones: ${op.config.ritmo.pausaMinMs} ms. Máximo ${op.config.maxProductos} productos.`);
        if (!(await sesion.vaciarCarrito())) anotar(`[${dispositivo}] Aviso: el carrito no estaba vacío al inicio.`);

        if (ej.controlPositivo) {
          eleccionControl ??= await elegirProductoControl(sesion, op.config);
          let res;
          if (eleccionControl.producto) {
            const moneda = (await sesion.carrito()).currency || 'MXN';
            res = await correrControl(sesion, eleccionControl.producto, moneda, guardarCaptura);
          } else res = { dispositivo, ok: false, motivo: eleccionControl.motivo!, capturas: [], pasos: [] };
          ej.controlPositivo.push(res);
          anotar(`[${dispositivo}] Control positivo ${res.ok ? 'OK' : 'FALLÓ'}: ${res.motivo}`);
          if (!res.ok)
            incompleta(
              `Control positivo falló en ${dispositivo}: ${res.motivo} La herramienta no pudo comprar un producto normal, así que en ${dispositivo} "no comprable" no es confiable y no se puede afirmar "0 comprables".`,
            );
          if (!(await sesion.vaciarCarrito())) anotar(`[${dispositivo}] Aviso: el carrito no quedó vacío después del control positivo.`);
          else anotar(`[${dispositivo}] Carrito vaciado después del control positivo.`);
        }

        for (const revision of op.revisiones) {
          if (!preparados.has(revision.id)) {
            anotar(`[${dispositivo}] Preparando: ${revision.nombre}`);
            preparados.set(revision.id, await revision.preparar(sesion, h));
          }
          anotar(`[${dispositivo}] Revisión: ${revision.nombre}`);
          await revision.ejecutar({
            ...h,
            sesion,
            preparado: preparados.get(revision.id),
            guardarCaptura,
          });
        }
      } catch (e) {
        if (e instanceof BloqueoDetectado) {
          bloqueo = e;
          anotar(`[${dispositivo}] ${e.message}`);
          incompleta(`Revisión detenida en ${dispositivo}: ${e.message}`);
        } else if (!esShopify) {
          throw e; // NoEsShopify o fallo de conexión antes de empezar
        } else {
          h.error(`Error inesperado en ${dispositivo}: ${mensaje(e)}`);
          incompleta(`La revisión en ${dispositivo} terminó antes de tiempo por un error: ${mensaje(e)}.`);
        }
      } finally {
        // Vaciar el carrito siempre que la tienda sea Shopify (una sola solicitud, sin reintentos).
        if (esShopify) {
          try {
            const vacio = await sesion.vaciarCarrito();
            ej.carritoVaciado[dispositivo] = vacio;
            anotar(`[${dispositivo}] Carrito vaciado al final: ${vacio ? 'sí, 0 artículos' : 'NO, revisar a mano'}.`);
          } catch (e) {
            ej.carritoVaciado[dispositivo] = false;
            anotar(`[${dispositivo}] No se pudo vaciar el carrito al final (${mensaje(e)}). La sesión era temporal y se descarta.`);
          }
        }
        await sesion.cerrar();
      }
    }

    // Unir resultados de todos los dispositivos (también tras un bloqueo, con lo que se alcanzó a revisar).
    let contador = 0;
    for (const revision of op.revisiones) {
      if (!preparados.has(revision.id)) continue;
      await revision.finalizar({
        ...herramientas(''),
        preparado: preparados.get(revision.id),
        dispositivos: op.dispositivos,
        registrar: async (hn) => {
          validarHallazgo(hn);
          const id = `H-${String(++contador).padStart(3, '0')}`;
          ej.hallazgos.push({ ...hn, id, fecha: new Date().toISOString(), estado: 'por verificar' });
          anotar(`Hallazgo ${id} (${hn.clasificacion}${hn.severidad ? `, ${hn.severidad}` : ''}, ${hn.dispositivos.join(' y ') || 'sin abrir'}): ${hn.titulo}`);
          return id;
        },
      });
      if (revision.datos) (ej.datos ??= {})[revision.id] = revision.datos(preparados.get(revision.id));
    }
  } finally {
    await navegador.close();
    ej.fin = new Date().toISOString();
    if (carpeta) await guardarEjecucion(carpeta, ej);
  }

  return { carpeta: carpeta!, ejecucion: ej, bloqueo };
}

/** Cifras para la tabla resumen por tienda. */
export function resumenEjecucion(ej: Ejecucion) {
  const abiertos = ej.clasificaciones.filter((c) => c.dispositivos.length > 0);
  const cuenta = (k: string) => ej.clasificaciones.filter((c) => c.clasificacion === k).length;
  const ms = ej.fin ? Date.parse(ej.fin) - Date.parse(ej.inicio) : 0;
  const comprables = cuenta('comprable');
  const controlFallido = !!ej.controlPositivo && (ej.controlPositivo.length < ej.dispositivos.length || ej.controlPositivo.some((c) => !c.ok));
  return {
    productosRevisados: abiertos.length,
    comprables,
    /** Nunca "0" si el control positivo falló: no se puede afirmar que no haya comprables. */
    comprablesTexto: !ej.revisiones.includes('productos-internos')
      ? 'no aplica (no se corrió productos-internos)'
      : comprables === 0 && controlFallido
        ? 'sin dato (falló el control positivo)'
        : String(comprables),
    controlPositivo: !ej.controlPositivo ? 'no se corrió' : ej.controlPositivo.map((c) => `${c.dispositivo}: ${c.ok ? 'OK' : 'falló'}`).join(', ') || 'no se llegó a correr',
    visibles: cuenta('visible pero no comprable'),
    revisarAMano: cuenta('revisar a mano'),
    descartados: cuenta('descartado'),
    errores: ej.errores.length,
    cobertura: ej.cobertura.completa ? 'completa' : 'cobertura incompleta',
    duracion: `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`,
  };
}
