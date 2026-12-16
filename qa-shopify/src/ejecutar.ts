import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import type { Configuracion } from './config.ts';
import { guardarEjecucion } from './hallazgos.ts';
import type { Revision } from './revisiones/tipos.ts';
import { Ritmo } from './ritmo.ts';
import { BloqueoDetectado, Sesion } from './sesion.ts';
import type { Dispositivo, Ejecucion } from './tipos.ts';

export interface OpcionesRevision {
  url: string;
  config: Configuracion;
  revisiones: Revision[];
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

/**
 * Corre las revisiones en cada dispositivo, uno tras otro, y deja todos los
 * hallazgos en estado "por verificar". Pase lo que pase, al final intenta
 * vaciar el carrito de cada sesión.
 */
export async function revisarTienda(op: OpcionesRevision): Promise<ResultadoRevision> {
  const log = op.log ?? ((m: string) => console.log(m));
  const inicio = new Date();
  const base = new URL(op.url).origin + '/';
  const carpeta = path.resolve(op.carpetaSalida, nombreCarpeta(base, inicio));
  await mkdir(path.join(carpeta, 'capturas'), { recursive: true });

  const ej: Ejecucion = {
    version: 1,
    tienda: base,
    inicio: inicio.toISOString(),
    revisiones: op.revisiones.map((r) => r.id),
    dispositivos: op.dispositivos,
    agencia: op.config.agencia,
    bitacora: [],
    carritoVaciado: {},
    hallazgos: [],
  };
  const anotar = (m: string) => {
    ej.bitacora.push(m);
    log(m);
  };

  const ritmo = new Ritmo(op.config.ritmo.pausaMinMs, op.config.ritmo.variacionMs);
  const navegador = await chromium.launch();
  let bloqueo: BloqueoDetectado | undefined;
  let contador = 0;

  try {
    let productos: string[] | undefined;

    for (const dispositivo of op.dispositivos) {
      if (bloqueo) break;
      const sesion = await Sesion.abrir(navegador, dispositivo, base, ritmo, ej.bitacora);
      try {
        anotar(`[${dispositivo}] Inicio. Pausa mínima entre acciones: ${op.config.ritmo.pausaMinMs} ms.`);
        if (!(await sesion.vaciarCarrito())) anotar(`[${dispositivo}] Aviso: el carrito no estaba vacío al inicio.`);
        productos ??= await reunirProductos(sesion, op.config, anotar);

        for (const revision of op.revisiones) {
          anotar(`[${dispositivo}] Revisión: ${revision.nombre}`);
          await revision.ejecutar({
            sesion,
            config: op.config,
            productos,
            log: (m) => anotar(`[${dispositivo}] ${m}`),
            registrar: async (h) => {
              const id = `H-${String(++contador).padStart(3, '0')}`;
              const captura = path.join('capturas', `${id}.png`);
              const { capturaBuffer, ...resto } = h;
              ej.hallazgos.push({ id, ...resto, captura, fecha: new Date().toISOString(), estado: 'por verificar' });
              await writeFile(path.join(carpeta, captura), capturaBuffer);
              anotar(`[${dispositivo}] Hallazgo ${id} (${h.severidad}): ${h.titulo}`);
            },
          });
        }
      } catch (e) {
        if (e instanceof BloqueoDetectado) {
          bloqueo = e;
          anotar(`[${dispositivo}] ${e.message}`);
        } else throw e;
      } finally {
        // Vaciar el carrito siempre, incluso tras un error o bloqueo (una sola solicitud, sin reintentos).
        try {
          const vacio = await sesion.vaciarCarrito();
          ej.carritoVaciado[dispositivo] = vacio;
          anotar(`[${dispositivo}] Carrito vaciado al final: ${vacio ? 'sí, 0 artículos' : 'NO, revisar a mano'}.`);
        } catch (e) {
          anotar(`[${dispositivo}] No se pudo vaciar el carrito al final (${(e as Error).message}). La sesión era temporal y se descarta.`);
        }
        await sesion.cerrar();
      }
    }
  } finally {
    await navegador.close();
    ej.fin = new Date().toISOString();
    await guardarEjecucion(carpeta, ej);
  }

  return { carpeta, ejecucion: ej, bloqueo };
}

async function reunirProductos(sesion: Sesion, config: Configuracion, anotar: (m: string) => void): Promise<string[]> {
  const lista = [...config.productos];
  if (config.descubrirProductos.activo) {
    const { datos } = await sesion.json<{ products: { handle: string }[] }>(
      `/products.json?limit=${config.descubrirProductos.limite}`,
    );
    const extra = (datos?.products ?? []).map((p) => p.handle).filter((h) => !lista.includes(h));
    anotar(`Productos descubiertos en /products.json: ${extra.length}.`);
    lista.push(...extra);
  }
  anotar(`Productos a probar: ${lista.length}.`);
  return lista;
}
