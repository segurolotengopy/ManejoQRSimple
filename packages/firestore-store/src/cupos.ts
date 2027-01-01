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
 *
 * **Cola por clave dentro del proceso.** Una ráfaga del mismo consumidor (5 a 20
 * pedidos simultáneos) compite por un único documento: las transacciones se
 * pisan, se reintentan, vencen el límite y dan 503 gastando lugares sin emitir
 * nada. Por eso las llamadas a `consumir` de una misma clave se ejecutan de a
 * una en este proceso, en orden de llegada, y solo entonces se abre la
 * transacción. Entre procesos distintos la transacción sigue siendo la que
 * garantiza el tope.
 *
 * **La espera tiene límite.** Una llamada que al salir de la cola lleva más de
 * `limiteMs` esperando termina en `INDISPONIBLE` sin abrir transacción; la que
 * llega a ejecutarse tiene su propio límite de `limiteMs`. El peor caso es así
 * de ≈ 2 × `limiteMs`, sin importar cuántas haya delante. No hay tope por
 * cantidad: rechazaría ráfagas legítimas.
 *
 * Una transacción vencida no se puede cancelar, pero deja de leer y de escribir,
 * también en sus reintentos. Residuo: un commit ya enviado puede completarse;
 * gasta un lugar sin emitir nada, nunca regala cupo.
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

/** El fallo de un pedido que no se atendió dentro del límite, en cola o en la transacción. */
function sinRespuestaATiempo(): Resultado<boolean, ErrorPuerto> {
  return fallo({
    tipo: 'INDISPONIBLE',
    mensaje: 'El contador de cupos no respondió a tiempo',
    reintentable: true,
    codigoProveedor: null,
  });
}

export class CupoFirestore implements CupoStore {
  constructor(
    private readonly db: Firestore,
    private readonly limiteMs: number = LIMITE_POR_DEFECTO_MS,
  ) {}

  /** Cola de cada clave: el último eslabón de la cadena. Se limpia al vaciarse. */
  private readonly colas = new Map<string, Promise<void>>();

  /** Cuántas claves tienen llamadas en curso o esperando. Para las pruebas de fugas. */
  get clavesEnCola(): number {
    return this.colas.size;
  }

  consumir(
    clave: string,
    ahora: Date,
    ventanaMs: number,
    maximo: number,
  ): Promise<Resultado<boolean, ErrorPuerto>> {
    const anterior = this.colas.get(clave) ?? Promise.resolve();
    // Reloj del proceso para medir la espera; `ahora` es la hora del negocio.
    const llegada = Date.now();
    // Nunca rechaza: cualquier excepción inesperada es un fallo cerrado, y un
    // fallo de esta llamada no rompe la cola de las siguientes.
    const mia = anterior
      .then(() =>
        Date.now() - llegada > this.limiteMs
          ? sinRespuestaATiempo()
          : this.ejecutar(clave, ahora, ventanaMs, maximo),
      )
      .catch((causa: unknown): Resultado<boolean, ErrorPuerto> => fallo(errorDeFirestore(causa)));
    const eslabon = mia.then(() => undefined);
    this.colas.set(clave, eslabon);
    void eslabon.then(() => {
      if (this.colas.get(clave) === eslabon) {
        this.colas.delete(clave);
      }
    });
    return mia;
  }

  private async ejecutar(
    clave: string,
    ahora: Date,
    ventanaMs: number,
    maximo: number,
  ): Promise<Resultado<boolean, ErrorPuerto>> {
    const ref = this.db.collection(COLECCION_CUPOS).doc(clave);
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    // El SDK no cancela una transacción: la vencida deja de leer y de escribir.
    let vencida = false;
    // Función y no la variable: TypeScript daría la segunda lectura por `false` tras la primera.
    const yaVencio = (): boolean => vencida;
    const sinRespuesta = new Promise<Resultado<boolean, ErrorPuerto>>((resolver) => {
      temporizador = setTimeout(() => {
        vencida = true;
        resolver(sinRespuestaATiempo());
      }, this.limiteMs);
    });

    const transaccion = this.db
      .runTransaction(
        async (tx): Promise<Resultado<boolean, ErrorPuerto>> => {
          if (yaVencio()) {
            return sinRespuestaATiempo();
          }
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
          // El límite pudo vencer mientras se leía.
          if (yaVencio()) {
            return sinRespuestaATiempo();
          }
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
