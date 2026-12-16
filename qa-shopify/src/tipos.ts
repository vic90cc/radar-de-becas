export type Severidad = 'crítica' | 'alta' | 'media' | 'baja';
export type EstadoHallazgo = 'por verificar' | 'aprobado' | 'descartado';
export type Dispositivo = 'móvil' | 'escritorio';
export type Clasificacion = 'comprable' | 'visible pero no comprable' | 'revisar a mano' | 'descartado';
export type TipoCaptura = 'producto' | 'carrito';

export interface Captura {
  tipo: TipoCaptura;
  dispositivo: Dispositivo;
  /** Ruta relativa a la carpeta de la ejecución. */
  archivo: string;
  descripcion: string;
}

export interface Hallazgo {
  id: string;
  revision: string;
  titulo: string;
  /** null en "revisar a mano": una persona decide si es un problema. */
  severidad: Severidad | null;
  clasificacion: Exclude<Clasificacion, 'descartado'>;
  /** Dispositivos donde ocurre esta clasificación. */
  dispositivos: Dispositivo[];
  /** Resultado distinto en otros dispositivos, si lo hubo. */
  diferencias: string[];
  /** URL que se abrió. */
  url: string;
  /** URL donde terminó el navegador tras las redirecciones. */
  urlFinal: string;
  /** Cómo se encontró el producto y por qué es sospechoso. */
  origen: string;
  precioVisible: string | null;
  pasos: string[];
  esperado: string;
  actual: string;
  capturas: Captura[];
  /** ISO 8601. */
  fecha: string;
  estado: EstadoHallazgo;
  nota?: string;
  /** Fecha ISO del último cambio de estado hecho por una persona. */
  revisadoEn?: string;
}

/** Registro de cada producto evaluado, sea o no hallazgo. */
export interface RegistroClasificacion {
  handle: string;
  producto: string;
  /** Vacío cuando se descartó sin abrir la página. */
  dispositivos: Dispositivo[];
  clasificacion: Clasificacion;
  motivo: string;
  url: string;
  urlFinal?: string;
  hallazgo?: string;
  /** Hubo un error técnico (captura fallida, excepción, HTTP 5xx). */
  error?: boolean;
  fecha: string;
}

export interface Cobertura {
  completa: boolean;
  /** Por qué no es completa: fuentes que fallaron, bloqueos, límite de productos. */
  problemas: string[];
}

export interface Ejecucion {
  version: 3;
  tienda: string;
  plataforma: 'shopify';
  inicio: string;
  fin?: string;
  revisiones: string[];
  dispositivos: Dispositivo[];
  agencia: { nombre: string; logo?: string };
  /** Bitácora de eventos (bloqueos, solicitudes impedidas, carrito vaciado). */
  bitacora: string[];
  /** Si el carrito quedó confirmado en cero al final, por dispositivo. */
  carritoVaciado: Partial<Record<Dispositivo, boolean>>;
  cobertura: Cobertura;
  /** Errores técnicos (fuentes o productos). */
  errores: string[];
  clasificaciones: RegistroClasificacion[];
  hallazgos: Hallazgo[];
}

/** Hallazgo tal como lo produce una revisión, antes de recibir id/fecha/estado. */
export type HallazgoNuevo = Omit<Hallazgo, 'id' | 'fecha' | 'estado' | 'nota' | 'revisadoEn'>;
