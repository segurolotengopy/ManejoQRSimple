/**
 * La constancia de que el proveedor anuló un QR.
 *
 * Es un tipo marcado, como `ConciliacionAprobada`, y por la misma razón: la
 * máquina de estados exige una para soltar un QR que todavía se puede pagar,
 * así que no tiene que poder conseguirse sin haber anulado el QR de verdad.
 * La única forma de obtenerla es `anularEnProveedor()`, que hace la llamada
 * ella misma. Fabricarla exige pasarle un anulador falso: un acto deliberado,
 * no un descuido — que es todo lo que un tipo puede garantizar sobre un
 * efecto que ocurre fuera del programa.
 */

import { esExito, exito, fallo, type Resultado } from '../comun/resultado.js';
import type { OrigenQr, QrEmitido } from './cobro.js';

declare const marcaAnulacion: unique symbol;

/** Prueba de que el proveedor anuló este QR: ya no se puede pagar. */
export type QrAnulado = {
  readonly [marcaAnulacion]: 'qr-anulado';
  readonly referenciaProveedor: string;
  readonly anuladoEn: Date;
  /**
   * El riel en el que se anuló. Un proveedor de otro riel no anula el QR del
   * banco real aunque responda éxito para la misma referencia: la constancia
   * solo vale para un QR del mismo origen.
   */
  readonly origen: OrigenQr;
};

/**
 * Lo único que hace falta del `QrProvider`. Se declara por su forma y no se
 * importa de los puertos porque los puertos ya dependen de este módulo, y la
 * regla de dependencias prohíbe los ciclos.
 */
export type Anulador<E> = {
  /** Riel de los QR que este anulador puede anular. */
  readonly origen: OrigenQr;
  anular(referenciaProveedor: string): Promise<Resultado<void, E>>;
};

/** El anulador es de otro riel que el QR: su éxito no anularía el QR real. */
export type AnulacionDeOtroRiel = {
  readonly tipo: 'ANULACION_DE_OTRO_RIEL';
  readonly origenQr: OrigenQr;
  readonly origenAnulacion: OrigenQr;
};

/**
 * Anula el QR en el proveedor y, solo si lo logró, entrega la constancia.
 * Si el anulador es de otro riel que el QR, ni siquiera llama al proveedor.
 */
export async function anularEnProveedor<E>(
  anulador: Anulador<E>,
  qr: Pick<QrEmitido, 'referenciaProveedor' | 'origen'>,
  ahora: Date,
): Promise<Resultado<QrAnulado, E | AnulacionDeOtroRiel>> {
  if (anulador.origen !== qr.origen) {
    return fallo({
      tipo: 'ANULACION_DE_OTRO_RIEL',
      origenQr: qr.origen,
      origenAnulacion: anulador.origen,
    });
  }
  const anulado = await anulador.anular(qr.referenciaProveedor);
  if (!esExito(anulado)) {
    return anulado;
  }
  return exito({
    referenciaProveedor: qr.referenciaProveedor,
    anuladoEn: ahora,
    origen: anulador.origen,
  } as QrAnulado);
}
