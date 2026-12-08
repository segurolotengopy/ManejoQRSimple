import { z } from 'zod';

/**
 * El aviso del BNB, reducido a lo que se guarda: `z.object` descarta el resto
 * (glosa, banco de origen, datos adicionales).
 */
export const esquemaAviso = z
  .object({
    QRId: z
      .union([z.string(), z.number()])
      .transform(String)
      .pipe(z.string().regex(/^\d{1,15}$/)),
    // El banco usa "0" para «sin pago».
    VoucherId: z
      .string()
      .regex(/^[A-Za-z0-9]{1,32}$/)
      .refine((valor) => valor !== '0'),
    // Se guarda como texto: el banco no dice en qué zona horaria viene.
    TransactionDateTime: z.string().regex(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}$/),
    originName: z.string().trim().max(200).nullish(),
  })
  .transform((aviso) => ({
    qrId: aviso.QRId,
    voucherId: aviso.VoucherId,
    transactionDateTime: aviso.TransactionDateTime,
    originName: aviso.originName === undefined || aviso.originName === '' ? null : aviso.originName,
  }));

export type AvisoRecibido = z.infer<typeof esquemaAviso>;
