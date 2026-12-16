import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import type { Configuracion } from './config.ts';
import { guardarEjecucion } from './hallazgos.ts';
import type { Herramientas, Revision } from './revisiones/tipos.ts';
import { Ritmo } from './ritmo.ts';
import { BloqueoDetectado, Sesion } from './sesion.ts';
import type { Dispositivo, Ejecucion, Hallazgo, HallazgoNuevo } from './tipos.ts';

export interface OpcionesRevision {
  url: string;
  config: Configuracion;
  revisiones: Revision<any>[];
  dispositivos: Dispositivo[];
  carpetaSalida: string;
  log?: (m: string) => void;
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

/** Regla dura: "comprable" nunca se guarda sin captura del carrito. */
export function validarHallazgo(h: HallazgoNuevo): void {
  if (h.clasificacion === 'comprable' && !h.capturas.some((c) => c.tipo === 'carrito' && c.buffer.length > 0))
    throw new Error(`Hallazgo "${h.titulo}" marcado como comprable sin captura del carrito; no se guarda.`);
}

/**
 * 1. Confirma que la tienda es Shopify con /cart.js (si no, lanza NoEsShopify sin crear nada).
 * 2. Corre las revisiones en cada dispositivo, uno tras otro; todo hallazgo queda "por verificar".
 * 3. Pase lo que pase, al final intenta vaciar el carrito de cada sesión.
 */
export async function revisarTienda(op: OpcionesRevision): Promise<ResultadoRevision> {
  const log = op.log ?? ((m: string) => console.log(m));
  const inicio = new Date();
  const base = new URL(op.url).origin + '/';
  const ritmo = new Ritmo(op.config.ritmo.pausaMinMs, op.config.ritmo.variacionMs);
  const navegador = await chromium.launch();

  const ej: Ejecucion = {
    version: 2,
    tienda: base,
    plataforma: 'shopify',
    inicio: inicio.toISOString(),
    revisiones: op.revisiones.map((r) => r.id),
    dispositivos: op.dispositivos,
    agencia: op.config.agencia,
    bitacora: [],
    carritoVaciado: {},
    clasificaciones: [],
    hallazgos: [],
  };
  const anotar = (m: string) => {
    ej.bitacora.push(m);
    log(m);
  };

  let carpeta: string | undefined;
  let bloqueo: BloqueoDetectado | undefined;
  let contador = 0;
  const preparados = new Map<string, unknown>();

  try {
    for (const [i, dispositivo] of op.dispositivos.entries()) {
      if (bloqueo) break;
      const sesion = await Sesion.abrir(navegador, dispositivo, base, ritmo, ej.bitacora);
      let esShopify = i > 0;
      try {
        if (i === 0) {
          // Detección de plataforma: si falla, se cierra todo sin crear carpeta ni tocar el carrito.
          await sesion.detectarShopify();
          esShopify = true;
          anotar(`Plataforma confirmada: Shopify (${sesion.url('/cart.js')}).`);
          carpeta = path.resolve(op.carpetaSalida, nombreCarpeta(base, inicio));
          await mkdir(path.join(carpeta, 'capturas'), { recursive: true });
        }
        const dir = carpeta!;
        anotar(`[${dispositivo}] Inicio. Pausa mínima entre acciones: ${op.config.ritmo.pausaMinMs} ms.`);
        if (!(await sesion.vaciarCarrito())) anotar(`[${dispositivo}] Aviso: el carrito no estaba vacío al inicio.`);

        for (const revision of op.revisiones) {
          const herramientas: Herramientas = {
            config: op.config,
            log: (m) => anotar(`[${dispositivo}] ${m}`),
            clasificar: (r) => ej.clasificaciones.push({ ...r, fecha: new Date().toISOString() }),
          };
          if (!preparados.has(revision.id)) {
            anotar(`[${dispositivo}] Preparando: ${revision.nombre}`);
            preparados.set(revision.id, await revision.preparar(sesion, herramientas));
          }
          anotar(`[${dispositivo}] Revisión: ${revision.nombre}`);
          await revision.ejecutar({
            ...herramientas,
            sesion,
            preparado: preparados.get(revision.id),
            registrar: async (h) => {
              validarHallazgo(h);
              const id = `H-${String(++contador).padStart(3, '0')}`;
              const capturas: Hallazgo['capturas'] = [];
              for (const [n, c] of h.capturas.entries()) {
                const archivo = path.join('capturas', `${id}-${n + 1}-${c.tipo}.png`);
                await writeFile(path.join(dir, archivo), c.buffer);
                capturas.push({ tipo: c.tipo, archivo, descripcion: c.descripcion });
              }
              const { capturas: _buffers, ...datos } = h;
              ej.hallazgos.push({ ...datos, id, capturas, fecha: new Date().toISOString(), estado: 'por verificar' });
              anotar(`[${dispositivo}] Hallazgo ${id} (${h.clasificacion}, ${h.severidad}): ${h.titulo}`);
              return id;
            },
          });
        }
      } catch (e) {
        if (e instanceof BloqueoDetectado) {
          bloqueo = e;
          anotar(`[${dispositivo}] ${e.message}`);
        } else throw e;
      } finally {
        // Vaciar el carrito siempre que la tienda sea Shopify (una sola solicitud, sin reintentos).
        if (esShopify) {
          try {
            const vacio = await sesion.vaciarCarrito();
            ej.carritoVaciado[dispositivo] = vacio;
            anotar(`[${dispositivo}] Carrito vaciado al final: ${vacio ? 'sí, 0 artículos' : 'NO, revisar a mano'}.`);
          } catch (e) {
            ej.carritoVaciado[dispositivo] = false;
            anotar(`[${dispositivo}] No se pudo vaciar el carrito al final (${(e as Error).message}). La sesión era temporal y se descarta.`);
          }
        }
        await sesion.cerrar();
      }
    }
  } finally {
    await navegador.close();
    ej.fin = new Date().toISOString();
    if (carpeta) await guardarEjecucion(carpeta, ej);
  }

  return { carpeta: carpeta!, ejecucion: ej, bloqueo };
}
