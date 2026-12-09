/**
 * `@mqs/bnb-gateway` — adaptador de la API de Cobros QR Simple del BNB.
 * Único paquete que conoce esa API (docs/Integraciones/bnb/).
 *
 * Regla BNB-1: el aviso `ReceiveNotification` del banco **jamás** confirma un
 * pago; llega sin autenticar. Este paquete no expone ningún receptor.
 */

export const PAQUETE = '@mqs/bnb-gateway' as const;
export const EL_AVISO_DE_PAGO_CONFIRMA = false;

export {
  PaymentWatcherBnb,
  QrProviderBnb,
  VIGENCIA_MAXIMA_BNB_MS,
  type AlmacenImagenQrBnb,
} from './adaptadores.js';
export { ProveedorDeTokenBnb, leerExp } from './auth/token.js';
export { ClienteBnb } from './client/qr.js';
export { transporteObservado, type LlamadaAlBancoBnb } from './client/observacion.js';
export {
  errorDeEstado,
  errorPuerto,
  transporteFetch,
  type PeticionHttp,
  type RespuestaHttp,
  type Transporte,
} from './client/http.js';
export {
  describirBnb,
  leerConfigBnb,
  type AmbienteBnb,
  type ConfigBnb,
  type ErrorConfigBnb,
} from './config.js';
export { Secreto } from './secreto.js';
export { aDeteccionBnb, aFechaBnb, instanteBnb, type ErrorMapeoBnb } from './mapeo.js';
export { ESTADO_QR_BNB } from './schemas.js';
