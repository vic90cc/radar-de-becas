import type { Configuracion } from '../config.ts';
import type { Sesion } from '../sesion.ts';
import type { Dispositivo, HallazgoNuevo, RegistroClasificacion, TipoCaptura } from '../tipos.ts';

export interface Herramientas {
  config: Configuracion;
  log(mensaje: string): void;
  /** Guarda un producto evaluado (comprable, visible, revisar a mano o descartado). */
  clasificar(r: Omit<RegistroClasificacion, 'fecha'>): void;
  /** Anota que una fuente falló o se limitó: la cobertura deja de ser completa. */
  coberturaIncompleta(motivo: string): void;
  /** Anota un error técnico. */
  error(mensaje: string): void;
}

export interface ContextoDispositivo<P> extends Herramientas {
  sesion: Sesion;
  /** Lo que devolvió preparar() (una sola vez por ejecución). */
  preparado: P;
  /** Escribe la captura en disco y devuelve su ruta relativa. */
  guardarCaptura(buffer: Buffer, nombre: string, tipo: TipoCaptura, dispositivo: Dispositivo): Promise<string>;
}

export interface ContextoFinal<P> extends Herramientas {
  preparado: P;
  /** Dispositivos pedidos; si a alguno le faltan resultados (bloqueo) se anota como diferencia. */
  dispositivos: Dispositivo[];
  /** Guarda el hallazgo (ya unido entre dispositivos) y devuelve su id. */
  registrar(h: HallazgoNuevo): Promise<string>;
}

export interface Revision<P = unknown> {
  id: string;
  nombre: string;
  /** Trabajo común (reunir candidatos). Corre una vez, en la primera sesión. */
  preparar(sesion: Sesion, h: Herramientas): Promise<P>;
  /** Corre una vez por dispositivo y guarda resultados en `preparado`. */
  ejecutar(ctx: ContextoDispositivo<P>): Promise<void>;
  /** Une los resultados de todos los dispositivos y registra hallazgos. Corre aunque haya habido bloqueo. */
  finalizar(ctx: ContextoFinal<P>): Promise<void>;
  /** Datos completos que se guardan en hallazgos.json (opcional). */
  datos?(preparado: P): unknown;
}
