/**
 * Cuántos QRs puede pedirle un consumidor al banco por hora.
 *
 * No es una protección contra abuso genérico: es contra el escenario que el
 * propio modelo de amenazas acepta (T14, un token que vive meses en el
 * entorno de otro sistema y se puede filtrar). Con el token robado no se puede
 * confirmar un pago ni ver lo de otro, pero sí pedir QRs en bucle — y cada QR
 * queda **pagable hasta la medianoche** (respuesta C4 del banco), porque el
 * banco los vence por día. Mil QRs vivos no se anulan de a uno a esa
 * velocidad: es la amenaza T10 a escala.
 *
 * El contador es **compartido** (un `CupoStore`, en Firestore): reiniciar la
 * API o tener varias instancias no lo reinicia ni lo duplica. Si el contador no
 * responde, quien lo usa falla cerrado: sin cupo confirmado no se pide un QR al
 * banco. Está acá y no en un middleware genérico porque el recurso que protege
 * no son los pedidos HTTP sino los QRs emitidos en el banco.
 */

import type { CupoStore, ErrorPuerto, Resultado } from '@mqs/qr-core';

const HORA_MS = 3_600_000;

/** Techo del código: nadie sube el tope por variable de entorno más allá de esto. */
export const MAXIMO_ABSOLUTO_POR_HORA = 500;

/** Cuántos QRs por hora si no se configura nada. */
export const CUPO_POR_HORA_POR_DEFECTO = 60;

export type CupoDeConsumidores = {
  /**
   * Registra un pedido y dice si estaba dentro del cupo. Un fallo del contador
   * es un `Fallo`, nunca `true`.
   */
  readonly consumir: (
    consumidorId: string,
    ahora: Date,
  ) => Promise<Resultado<boolean, ErrorPuerto>>;
  readonly porHora: number;
};

/**
 * Lee el cupo del entorno (`CONSUMIDOR_MAX_QRS_POR_HORA`) y lo ata al contador.
 *
 * Un valor inválido no baja la guardia ni rompe el arranque: se usa el de por
 * defecto. Un valor por encima del techo del código se recorta.
 */
export function cupoDeConsumidores(
  env: Readonly<Record<string, string | undefined>>,
  cupos: CupoStore,
): CupoDeConsumidores {
  const pedido = Number(env['CONSUMIDOR_MAX_QRS_POR_HORA'] ?? '');
  const porHora =
    Number.isInteger(pedido) && pedido > 0
      ? Math.min(pedido, MAXIMO_ABSOLUTO_POR_HORA)
      : CUPO_POR_HORA_POR_DEFECTO;

  return {
    porHora,
    consumir: (consumidorId: string, ahora: Date) =>
      cupos.consumir(consumidorId, ahora, HORA_MS, porHora),
  };
}
