/**
 * La precondición de `guardar` sin emulador: con un doble de `runTransaction` se
 * prueba que solo se escribe si el documento sigue en el estado **y** la versión
 * de QR esperados (caso ABA: vencer y renovar devuelve el cobro al mismo
 * estado, con otro QR).
 */

import { centavos, esExito, esFallo, type Cobro } from '@mqs/qr-core';
import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { CobroRepositoryFirestore } from './repositorio.js';

const T0 = new Date('2026-08-27T12:00:00.000Z');

type Guardado = { readonly estado: string; readonly qrVersion: number };

function unCobro(): Cobro {
  const monto = centavos(12_345);
  if (!esExito(monto)) throw new Error('monto inválido');
  return {
    id: 'cobro-1',
    proveedor: 'baneco',
    cuentaCobro: 'cuenta-a',
    estado: 'ENVIADO',
    montoCentavos: monto.valor,
    moneda: 'BOB',
    qrVersion: 2,
    qrVigente: {
      qrVersion: 2,
      referenciaProveedor: 'qr-000002',
      emitidoEn: T0,
      venceEn: new Date(T0.getTime() + 3_600_000),
      origen: 'api-baneco',
      imagenRef: 'gs://demo/qr/000002.png',
      hashImagen: 'a'.repeat(64),
    },
    creadoEn: T0,
    telefonoCliente: '+59171234567',
    concepto: 'Servicio de prueba',
    consumidor: null,
  };
}

/** `guardado` es lo que hay en la base; `null`, que el documento no existe. */
function armar(guardado: Guardado | null) {
  const qrRef = { ruta: 'qr' };
  const cobroRef = { ruta: 'cobro', collection: () => ({ doc: () => qrRef }) };
  const escritos: unknown[] = [];
  const tx = {
    get: (ref: unknown) =>
      Promise.resolve(
        ref === cobroRef
          ? { exists: guardado !== null, data: () => guardado ?? undefined }
          : { exists: false, data: () => undefined },
      ),
    set: (ref: unknown) => {
      escritos.push(ref);
    },
  };
  const db = {
    collection: () => ({ doc: () => cobroRef }),
    runTransaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  } as unknown as Firestore;
  return { repo: new CobroRepositoryFirestore(db), escritos, cobroRef, qrRef };
}

describe('CobroRepositoryFirestore.guardar con precondición, sin emulador', () => {
  it('mismo estado y misma versión: escribe el cobro y su historial', async () => {
    const { repo, escritos, cobroRef, qrRef } = armar({ estado: 'ENVIADO', qrVersion: 2 });

    const r = await repo.guardar(unCobro(), { estado: 'ENVIADO', qrVersion: 2 });

    expect(esExito(r)).toBe(true);
    expect(escritos).toEqual([cobroRef, qrRef]);
  });

  it.each([
    ['la versión de QR cambió', { estado: 'ENVIADO', qrVersion: 1 } as const],
    ['el estado cambió', { estado: 'QR_ACTIVO', qrVersion: 2 } as const],
  ])('si %s: CONFLICTO y no escribe nada', async (_caso, esperado) => {
    const { repo, escritos } = armar({ estado: 'ENVIADO', qrVersion: 2 });

    const r = await repo.guardar(unCobro(), esperado);

    expect(esFallo(r) && r.error.tipo).toBe('CONFLICTO');
    expect(escritos).toHaveLength(0);
  });

  it('un cobro inexistente cuenta como BORRADOR con versión 0: escribe', async () => {
    const { repo, escritos, cobroRef, qrRef } = armar(null);

    const r = await repo.guardar(unCobro(), { estado: 'BORRADOR', qrVersion: 0 });

    expect(esExito(r)).toBe(true);
    expect(escritos).toEqual([cobroRef, qrRef]);
  });
});
