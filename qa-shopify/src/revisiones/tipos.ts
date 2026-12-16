import type { Configuracion } from '../config.ts';
import type { Sesion } from '../sesion.ts';
import type { HallazgoNuevo } from '../tipos.ts';

export interface ContextoRevision {
  sesion: Sesion;
  config: Configuracion;
  /** Handles de producto a probar (configurados + descubiertos). */
  productos: string[];
  registrar(h: HallazgoNuevo): Promise<void>;
  log(mensaje: string): void;
}

export interface Revision {
  id: string;
  nombre: string;
  ejecutar(ctx: ContextoRevision): Promise<void>;
}
