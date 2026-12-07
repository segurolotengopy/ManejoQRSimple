/**
 * Respuestas del banco, validadas en el borde (regla #11).
 *
 * Se declaran **solo los campos que se usan**: Zod descarta el resto, así que
 * el banco de origen, la cuenta de destino, la respuesta de la notificación y
 * el nombre del pagador no salen de acá (reglas #4 y #9).
 */

import { z } from 'zod';

export const ESTADO_QR_BNB = { NO_USADO: 1, USADO: 2, EXPIRADO: 3, CON_ERROR: 4 } as const;

/** El `id` llega como texto al generar y como número en las consultas. */
const idQr = z
  .union([z.number().int().nonnegative(), z.string()])
  .transform((v) => String(v))
  .pipe(z.string().regex(/^\d{1,15}$/));

const voucher = z.string().nullish();

export const sobre = z.object({ success: z.boolean() });

export const respuestaToken = z.object({ success: z.boolean(), message: z.string().nullish() });

export const respuestaGenerar = z.object({ id: idQr, qr: z.string().nullish() });

export const respuestaEstado = z.object({
  statusId: z.number().int(),
  expirationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  voucherId: voucher,
});

export const filaQr = z.object({
  id: idQr,
  amount: z.number(),
  currency: z.string(),
  statusId: z.number().int(),
  transactionDate: z.string().nullish(),
  gloss: z.string().nullish(),
  voucherId: voucher,
});

export const respuestaLista = z.object({ dTOqrDetails: z.array(filaQr) });

export type FilaQr = z.infer<typeof filaQr>;
export type EstadoDeQrBnb = z.infer<typeof respuestaEstado>;

export type SolicitudGenerarBnb = {
  readonly currency: 'BOB';
  readonly gloss: string;
  readonly amount: number;
  readonly singleUse: true;
  readonly expirationDate: string;
  readonly destinationAccountId: '1';
};
