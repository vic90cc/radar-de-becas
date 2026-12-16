export type Severidad = 'crítica' | 'alta' | 'media' | 'baja';
export type EstadoHallazgo = 'por verificar' | 'aprobado' | 'descartado';
export type Dispositivo = 'móvil' | 'escritorio';

export interface Hallazgo {
  id: string;
  revision: string;
  titulo: string;
  severidad: Severidad;
  dispositivo: Dispositivo;
  url: string;
  pasos: string[];
  esperado: string;
  actual: string;
  /** Ruta relativa a la carpeta de la ejecución. */
  captura: string;
  /** ISO 8601. */
  fecha: string;
  estado: EstadoHallazgo;
  nota?: string;
  /** Fecha ISO del último cambio de estado hecho por una persona. */
  revisadoEn?: string;
}

export interface Ejecucion {
  version: 1;
  tienda: string;
  inicio: string;
  fin?: string;
  revisiones: string[];
  dispositivos: Dispositivo[];
  agencia: { nombre: string; logo?: string };
  /** Bitácora de eventos de seguridad (bloqueos, solicitudes impedidas, carrito vaciado). */
  bitacora: string[];
  /** Si el carrito quedó confirmado en cero al final, por dispositivo. */
  carritoVaciado: Partial<Record<Dispositivo, boolean>>;
  hallazgos: Hallazgo[];
}

/** Hallazgo tal como lo produce una revisión, antes de recibir id/fecha/estado. */
export type HallazgoNuevo = Omit<Hallazgo, 'id' | 'fecha' | 'estado' | 'captura' | 'nota' | 'revisadoEn'> & {
  /** Nombre de archivo sugerido (sin extensión) para la captura. */
  capturaBuffer: Buffer;
};
