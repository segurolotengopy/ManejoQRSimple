import type { Firestore } from 'firebase-admin/firestore';

import type { AlmacenAvisos } from './tipos.js';

export const COLECCION_AVISOS_BNB = 'avisosBnb';

/** Código gRPC `ALREADY_EXISTS`. */
const YA_EXISTE = 6;

export function crearAlmacenFirestore(db: Firestore): AlmacenAvisos {
  return {
    async guardar(aviso) {
      const { qrId, voucherId, transactionDateTime, originName, recibidoEn } = aviso;
      try {
        // `create` falla si el documento existe: el primero que llegó queda intacto.
        await db
          .collection(COLECCION_AVISOS_BNB)
          .doc(`${qrId}_${voucherId}`)
          .create({ qrId, voucherId, transactionDateTime, originName, recibidoEn });
        return 'nuevo';
      } catch (error: unknown) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === YA_EXISTE) {
          return 'repetido';
        }
        throw error;
      }
    },
  };
}
