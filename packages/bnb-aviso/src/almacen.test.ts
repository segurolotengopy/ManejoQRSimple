import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

import { crearAlmacenFirestore } from './almacen.js';

const aviso = {
  qrId: '123',
  voucherId: '1J9F121212',
  transactionDateTime: '19/10/2020 17:30:15',
  originName: null,
  recibidoEn: new Date('2026-12-07T12:00:00.000Z'),
};

function dobleDeFirestore(create: () => Promise<unknown>) {
  const doc = vi.fn(() => ({ create: vi.fn(create) }));
  const collection = vi.fn(() => ({ doc }));
  return { db: { collection } as unknown as Firestore, collection, doc };
}

const errorConCodigo = (code: number) => Object.assign(new Error('grpc'), { code });

describe('almacén de avisos', () => {
  it('crea el documento {QRId}_{VoucherId} en avisosBnb', async () => {
    const { db, collection, doc } = dobleDeFirestore(() => Promise.resolve({}));
    await expect(crearAlmacenFirestore(db).guardar(aviso)).resolves.toBe('nuevo');
    expect(collection).toHaveBeenCalledWith('avisosBnb');
    expect(doc).toHaveBeenCalledWith('123_1J9F121212');
  });

  it('el código gRPC 6 (ya existe) es un repetido', async () => {
    const { db } = dobleDeFirestore(() => Promise.reject(errorConCodigo(6)));
    await expect(crearAlmacenFirestore(db).guardar(aviso)).resolves.toBe('repetido');
  });

  it('cualquier otro fallo se propaga: no se da por guardado', async () => {
    const { db } = dobleDeFirestore(() => Promise.reject(errorConCodigo(14)));
    await expect(crearAlmacenFirestore(db).guardar(aviso)).rejects.toMatchObject({ code: 14 });
  });

  it('solo expone guardar: no hay cómo actualizar ni borrar', () => {
    const { db } = dobleDeFirestore(() => Promise.resolve({}));
    expect(Object.keys(crearAlmacenFirestore(db))).toStrictEqual(['guardar']);
  });
});
