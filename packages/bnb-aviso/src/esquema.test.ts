import { describe, expect, it } from 'vitest';

import { esquemaAviso } from './esquema.js';

const base = {
  QRId: '123',
  VoucherId: '1J9F121212',
  TransactionDateTime: '19/10/2020 17:30:15',
  originName: 'PAGADOR DE PRUEBA',
};

const parsear = (cambios: Record<string, unknown>) => esquemaAviso.safeParse({ ...base, ...cambios });

describe('esquema del aviso del BNB', () => {
  it('descarta todo lo que no se guarda', () => {
    const r = parsear({ Gloss: 'x', sourceBankId: 1, additionalData: '', otro: 1 });
    expect(r.data).toStrictEqual({
      qrId: '123',
      voucherId: '1J9F121212',
      transactionDateTime: '19/10/2020 17:30:15',
      originName: 'PAGADOR DE PRUEBA',
    });
  });

  it('acepta QRId numérico y lo guarda como texto', () => {
    expect(parsear({ QRId: 987 }).data?.qrId).toBe('987');
  });

  it.each([undefined, null, '', '   '])('originName %j queda en null', (originName) => {
    expect(parsear({ originName }).data?.originName).toBeNull();
  });

  it('recorta los espacios de originName y admite hasta 200 caracteres', () => {
    expect(parsear({ originName: '  A  ' }).data?.originName).toBe('A');
    expect(parsear({ originName: 'a'.repeat(200) }).success).toBe(true);
  });

  it.each([
    ['QRId ausente', { QRId: undefined }],
    ['QRId con letras', { QRId: '12a' }],
    ['QRId con barra', { QRId: '1/2' }],
    ['QRId de 16 dígitos', { QRId: '1'.repeat(16) }],
    ['QRId negativo', { QRId: -1 }],
    ['QRId decimal', { QRId: 1.5 }],
    ['QRId booleano', { QRId: true }],
    ['VoucherId ausente', { VoucherId: undefined }],
    ['VoucherId "0"', { VoucherId: '0' }],
    ['VoucherId vacío', { VoucherId: '' }],
    ['VoucherId con guion', { VoucherId: 'AB-1' }],
    ['VoucherId de 33', { VoucherId: 'a'.repeat(33) }],
    ['VoucherId numérico', { VoucherId: 12 }],
    ['fecha ausente', { TransactionDateTime: undefined }],
    ['fecha ISO', { TransactionDateTime: '2020-10-19T17:30:15Z' }],
    ['originName de 201', { originName: 'a'.repeat(201) }],
    ['originName numérico', { originName: 5 }],
  ])('rechaza %s', (_caso, cambios) => {
    expect(parsear(cambios).success).toBe(false);
  });

  it.each([null, [], 'texto', 3])('rechaza un cuerpo que es %j', (cuerpo) => {
    expect(esquemaAviso.safeParse(cuerpo).success).toBe(false);
  });
});
