import type { Configuracion } from '../config.ts';
import type { Sesion } from '../sesion.ts';
import type { HallazgoNuevo, RegistroClasificacion } from '../tipos.ts';

export interface Herramientas {
  config: Configuracion;
  log(mensaje: string): void;
  /** Guarda un producto evaluado (comprable, visible pero no comprable o descartado). */
  clasificar(r: Omit<RegistroClasificacion, 'fecha'>): void;
}

export interface ContextoRevision<P> extends Herramientas {
  sesion: Sesion;
  /** Lo que devolvió preparar() (se calcula una sola vez por ejecución). */
  preparado: P;
  /** Guarda el hallazgo y devuelve su id. */
  registrar(h: HallazgoNuevo): Promise<string>;
}

export interface Revision<P = unknown> {
  id: string;
  nombre: string;
  /** Trabajo común a todos los dispositivos (p. ej. reunir candidatos). Corre en la primera sesión. */
  preparar(sesion: Sesion, h: Herramientas): Promise<P>;
  /** Corre una vez por dispositivo. */
  ejecutar(ctx: ContextoRevision<P>): Promise<void>;
}
