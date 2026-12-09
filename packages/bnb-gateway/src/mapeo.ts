/**
 * Traducción entre las respuestas del BNB y el dominio.
 *
 * La especificación no dice en qué zona horaria vienen las fechas. Se supone
 * hora de Bolivia (UTC-4) **solo hasta que el banco lo confirme**; una hora que
 * quede en el futuro se rechaza, que es lo que pasaría si mandaran UTC.
 */

import {
  claveBnb,
  desdeDecimalBob,
  esExito,
  exito,
  fallo,
  registrarDeteccion,
  type DeteccionDePago,
  type Resultado,
} from '@mqs/qr-core';

import type { FilaQr } from './schemas.js';

const OFFSET_BOLIVIA_MS = -4 * 3_600_000;
const TOLERANCIA_FUTURO_MS = 5 * 60_000;
const SIN_PAGO = '0001-01-01T00:00:00';

export type ErrorMapeoBnb = {
  readonly tipo:
    | 'IMPORTE_NO_REPRESENTABLE'
    | 'MONEDA_NO_SOPORTADA'
    | 'FECHA_INVALIDA'
    | 'SIN_CODIGO_DE_PAGO';
};

/** Código de bancarización: 10 alfanuméricos. `null`, vacío o «0» es «sin pago». */
export function codigoDePago(voucherId: string | null | undefined): string | null {
  return voucherId !== null && voucherId !== undefined && /^[A-Za-z0-9]{10}$/.test(voucherId)
    ? voucherId
    : null;
}

/** `yyyy-MM-dd` en hora boliviana. */
export function aFechaBnb(fecha: Date): string {
  return new Date(fecha.getTime() + OFFSET_BOLIVIA_MS).toISOString().slice(0, 10);
}

/** Resta días a un `yyyy-MM-dd`. */
export function diasAntes(dia: string, cuantos: number): string {
  return new Date(Date.parse(`${dia}T00:00:00.000Z`) - cuantos * 86_400_000).toISOString().slice(0, 10);
}

export function instanteBnb(texto: string, ahora: Date): Date | null {
  if (texto === SIN_PAGO || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(texto)) return null;
  const comoUtc = Date.parse(`${texto}.000Z`);
  // Una fecha imposible (31 de febrero) se corre sola: se compara de ida y vuelta.
  if (Number.isNaN(comoUtc) || new Date(comoUtc).toISOString().slice(0, 19) !== texto) return null;
  const instante = comoUtc - OFFSET_BOLIVIA_MS;
  return instante > ahora.getTime() + TOLERANCIA_FUTURO_MS ? null : new Date(instante);
}

/**
 * Convierte la fila de un QR **usado** en una detección.
 *
 * El monto es el del QR generado: el banco no informa el pagado (brecha B13).
 */
export function aDeteccionBnb(fila: FilaQr, ahora: Date): Resultado<DeteccionDePago, ErrorMapeoBnb> {
  if (fila.currency !== 'BOB') return fallo({ tipo: 'MONEDA_NO_SOPORTADA' });
  const voucher = codigoDePago(fila.voucherId);
  if (voucher === null) return fallo({ tipo: 'SIN_CODIGO_DE_PAGO' });
  const monto = desdeDecimalBob(String(fila.amount));
  if (!esExito(monto)) return fallo({ tipo: 'IMPORTE_NO_REPRESENTABLE' });
  const ocurridoEn = instanteBnb(fila.transactionDate ?? '', ahora);
  if (ocurridoEn === null) return fallo({ tipo: 'FECHA_INVALIDA' });

  return exito(
    registrarDeteccion({
      idDeduplicacion: claveBnb(fila.id, voucher),
      montoCentavos: monto.valor,
      ocurridoEn,
      origen: 'watcher-bnb',
      referencia: fila.gloss ?? null,
    }),
  );
}
