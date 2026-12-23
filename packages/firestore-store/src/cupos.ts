/**
 * `CupoStore` sobre Firestore: `cuposConsumidor/{consumidorId}`.
 *
 * El documento guarda las **marcas de tiempo** (ms) de los QRs pedidos en la
 * última ventana, y cada pedido corre en una transacción: lee las marcas,
 * aplica la regla de la ventana (`aplicarCupo`, la misma del mock) y solo si
 * entra las vuelve a escribir. Un contador con `FieldValue.increment` y ventana
 * fija permitiría hasta el doble del tope en el cambio de ventana; esto no.
 *
 * El máximo del código es 500, así que el documento queda muy por debajo del
 * límite de 1 MiB. La clave es el `consumidorId`, que ya cumple
 * `^[a-z0-9][a-z0-9-]{1,30}$` y sirve tal cual como id de documento.
 *
 * **Falla cerrado.** Todo lo que no sea «entró» o «agotado» es un `Fallo`: un
 * documento corrupto jamás se trata como vacío (eso regalaría el cupo
 * completo), y una transacción que no responde dentro de `limiteMs` termina en
 * `INDISPONIBLE` en vez de colgar el pedido. Los mensajes son fijos: no llevan
 * el texto de la causa.
 */

import {
  aplicarCupo,
  exito,
  fallo,
  type CupoStore,
  type ErrorPuerto,
  type Resultado,
} from '@mqs/qr-core';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';

export const COLECCION_CUPOS = 'cuposConsumidor';

/** Cuánto espera el adaptador al contador antes de darlo por caído. */
const LIMITE_POR_DEFECTO_MS = 5_000;

/** Reintentos de la transacción ante contención (el SDK usa 5 por defecto). */
const INTENTOS_DE_TRANSACCION = 10;

/** Códigos gRPC que significan «ahora no»: DEADLINE_EXCEEDED, RESOURCE_EXHAUSTED, ABORTED, UNAVAILABLE. */
const CODIGOS_REINTENTABLES: ReadonlySet<number> = new Set([4, 8, 10, 14]);

const cupoDoc = z.object({ marcas: z.array(z.number().int().nonnegative()) });

export class CupoFirestore implements CupoStore {
  constructor(
    private readonly db: Firestore,
    private readonly limiteMs: number = LIMITE_POR_DEFECTO_MS,
  ) {}

  async consumir(
    clave: string,
    ahora: Date,
    ventanaMs: number,
    maximo: number,
  ): Promise<Resultado<boolean, ErrorPuerto>> {
    const ref = this.db.collection(COLECCION_CUPOS).doc(clave);
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    const sinRespuesta = new Promise<Resultado<boolean, ErrorPuerto>>((resolver) => {
      temporizador = setTimeout(() => {
        resolver(
          fallo({
            tipo: 'INDISPONIBLE',
            mensaje: 'El contador de cupos no respondió a tiempo',
            reintentable: true,
            codigoProveedor: null,
          }),
        );
      }, this.limiteMs);
    });

    const transaccion = this.db
      .runTransaction(
        async (tx): Promise<Resultado<boolean, ErrorPuerto>> => {
          const snap = await tx.get(ref);
          let marcas: readonly number[] = [];
          if (snap.exists) {
            const valido = cupoDoc.safeParse(snap.data());
            if (!valido.success) {
              // Nunca como vacío: sería regalar el cupo entero a quien lo corrompa.
              return fallo({
                tipo: 'RESPUESTA_INVALIDA',
                mensaje: 'El documento del cupo no tiene la forma esperada',
                reintentable: false,
                codigoProveedor: null,
              });
            }
            marcas = valido.data.marcas;
          }
          const decision = aplicarCupo(marcas, ahora.getTime(), ventanaMs, maximo);
          if (decision.dentro) {
            tx.set(ref, { marcas: [...decision.marcas] });
          }
          return exito(decision.dentro);
        },
        { maxAttempts: INTENTOS_DE_TRANSACCION },
      )
      .catch((causa: unknown): Resultado<boolean, ErrorPuerto> => fallo(errorDeFirestore(causa)));

    try {
      return await Promise.race([transaccion, sinRespuesta]);
    } finally {
      clearTimeout(temporizador);
    }
  }
}

function codigoDe(causa: unknown): number | null {
  return typeof causa === 'object' && causa !== null && 'code' in causa && typeof causa.code === 'number'
    ? causa.code
    : null;
}

function errorDeFirestore(causa: unknown): ErrorPuerto {
  const codigo = codigoDe(causa);
  const reintentable = codigo !== null && CODIGOS_REINTENTABLES.has(codigo);
  return {
    tipo: reintentable ? 'INDISPONIBLE' : 'RESPUESTA_INVALIDA',
    mensaje: 'Firestore falló en el contador de cupos',
    reintentable,
    codigoProveedor: codigo === null ? null : String(codigo),
  };
}
