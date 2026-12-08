/**
 * El aviso del BNB se guarda y nada más: este paquete no confirma ni toca
 * cobros. El aviso llega sin firma, así que como mucho sirve de disparador
 * para consultar al banco (regla BANECO-1 aplicada al BNB).
 */

import { esquemaAviso } from './esquema.js';
import { ipDeOrigen, type FiltroDeIps } from './ips.js';
import { rutaAutorizada } from './secreto-ruta.js';
import type {
  AlmacenAvisos,
  EventoDeRegistro,
  MotivoDeRechazo,
  Peticion,
  Respuesta,
} from './tipos.js';

export const LIMITE_BYTES = 8192;

const TIPO_JSON = /^application\/json\s*(;\s*charset=[^;]+)?$/i;

export interface Dependencias {
  readonly almacen: AlmacenAvisos;
  readonly ipPermitida: FiltroDeIps;
  readonly obtenerSecreto: () => string;
  readonly ahora: () => Date;
  readonly registrar: (evento: EventoDeRegistro) => void;
}

export type Receptor = (peticion: Peticion) => Promise<Respuesta>;

export function crearReceptor(deps: Dependencias): Receptor {
  return async (peticion) => {
    const ipOrigen = ipDeOrigen(peticion.xForwardedFor);
    // Todo rechazo es igual por fuera: no se revela qué control falló.
    const rechazar = (motivo: MotivoDeRechazo): Respuesta => {
      deps.registrar({ resultado: 'rechazado', motivo, ipOrigen });
      return { status: 404 };
    };

    if (peticion.metodo !== 'POST') return rechazar('metodo');
    if (ipOrigen === null || !deps.ipPermitida(ipOrigen)) return rechazar('ip');
    if (!rutaAutorizada(peticion.ruta, deps.obtenerSecreto())) return rechazar('ruta');
    if (!TIPO_JSON.test(peticion.contentType ?? '')) return rechazar('content-type');
    const { rawBody } = peticion;
    if (rawBody === undefined || rawBody.length > LIMITE_BYTES) return rechazar('tamano');

    let cuerpo: unknown;
    try {
      cuerpo = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return rechazar('json');
    }
    const aviso = esquemaAviso.safeParse(cuerpo);
    if (!aviso.success) return rechazar('esquema');

    try {
      const guardado = await deps.almacen.guardar({ ...aviso.data, recibidoEn: deps.ahora() });
      deps.registrar({
        resultado: guardado === 'nuevo' ? 'aceptado' : 'repetido',
        qrId: aviso.data.qrId,
      });
      return { status: 200, cuerpo: { success: true, message: 'OK' } };
    } catch {
      // El error no se registra: su texto puede traer la ruta del documento.
      deps.registrar({ resultado: 'error-almacen' });
      return { status: 503, cuerpo: { success: false, message: 'Error temporal' } };
    }
  };
}
