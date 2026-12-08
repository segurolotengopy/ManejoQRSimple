import type { AvisoRecibido } from './esquema.js';

export type AvisoGuardado = AvisoRecibido & { readonly recibidoEn: Date };

/** Solo guardar: un aviso no se actualiza ni se borra. */
export interface AlmacenAvisos {
  guardar(aviso: AvisoGuardado): Promise<'nuevo' | 'repetido'>;
}

export interface Peticion {
  readonly metodo: string;
  readonly ruta: string;
  readonly contentType: string | undefined;
  readonly xForwardedFor: string | undefined;
  readonly rawBody: Buffer | undefined;
}

export interface Respuesta {
  readonly status: 200 | 404 | 503;
  readonly cuerpo?: { readonly success: boolean; readonly message: string };
}

export type MotivoDeRechazo =
  | 'metodo'
  | 'ip'
  | 'ruta'
  | 'content-type'
  | 'tamano'
  | 'json'
  | 'esquema';

/**
 * Todo lo que se puede registrar. El tipo no tiene dónde poner el cuerpo, el
 * nombre del pagador, el VoucherId ni la ruta.
 */
export type EventoDeRegistro =
  | { readonly resultado: 'aceptado' | 'repetido'; readonly qrId: string }
  | { readonly resultado: 'rechazado'; readonly motivo: MotivoDeRechazo; readonly ipOrigen: string | null }
  | { readonly resultado: 'error-almacen' };
