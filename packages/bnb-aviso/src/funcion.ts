/** Cableado de la Cloud Function. Sin reglas: todo se decide en `receptor.ts`. */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import { onRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';

import { crearAlmacenFirestore } from './almacen.js';
import { cargarFiltroDeIps } from './ips.js';
import { crearReceptor, type Receptor } from './receptor.js';
import type { EventoDeRegistro } from './tipos.js';

// Confirmada por Andres: us-central1, igual que Firestore.
export const REGION = 'us-central1';

// Cuenta propia: solo Firestore y su secreto, nunca la de Compute por defecto.
export const CUENTA_DE_EJECUCION = 'bnb-aviso-run@manejoqrsimple.iam.gserviceaccount.com';

const secretoDeRuta = defineSecret('BNB_AVISO_SECRETO_RUTA');

interface SolicitudHttp {
  readonly method: string;
  readonly path: string;
  readonly headers: {
    readonly 'content-type'?: string | undefined;
    readonly 'x-forwarded-for'?: string | string[] | undefined;
  };
  readonly rawBody?: Buffer | undefined;
}

interface RespuestaHttp {
  status(codigo: number): { json(cuerpo: unknown): unknown; end(): unknown };
}

export function crearManejador(recibir: Receptor) {
  return async (req: SolicitudHttp, res: RespuestaHttp): Promise<void> => {
    const reenviado = req.headers['x-forwarded-for'];
    const respuesta = await recibir({
      metodo: req.method,
      ruta: req.path,
      contentType: req.headers['content-type'],
      xForwardedFor: Array.isArray(reenviado) ? reenviado.join(',') : reenviado,
      rawBody: req.rawBody,
    });
    const salida = res.status(respuesta.status);
    if (respuesta.cuerpo === undefined) {
      salida.end();
    } else {
      salida.json(respuesta.cuerpo);
    }
  };
}

const SEVERIDAD = {
  aceptado: 'INFO',
  repetido: 'INFO',
  rechazado: 'WARNING',
  'error-almacen': 'ERROR',
} as const;

const registrar = (evento: EventoDeRegistro): void => {
  logger.write({ severity: SEVERIDAD[evento.resultado], message: 'bnb-aviso', ...evento });
};

const manejar = crearManejador(
  crearReceptor({
    almacen: {
      guardar(aviso) {
        if (getApps().length === 0) initializeApp();
        return crearAlmacenFirestore(getFirestore()).guardar(aviso);
      },
    },
    ipPermitida: cargarFiltroDeIps(new URL('../config/ips-bnb.json', import.meta.url)),
    obtenerSecreto: () => secretoDeRuta.value(),
    ahora: () => new Date(),
    registrar,
  }),
);

export const bnbAviso = onRequest(
  {
    region: REGION,
    maxInstances: 2,
    minInstances: 0,
    memory: '256MiB',
    timeoutSeconds: 10,
    invoker: 'public',
    serviceAccount: CUENTA_DE_EJECUCION,
    secrets: [secretoDeRuta],
  },
  manejar,
);
