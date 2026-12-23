/**
 * El adaptador del cupo sin emulador: con un doble de Firestore se prueba lo
 * que no depende de la base, es decir, que todo fallo termina en un `Fallo`
 * (el cupo falla cerrado) y que el límite propio de tiempo corta una
 * transacción que no responde.
 */

import { esFallo } from '@mqs/qr-core';
import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CupoFirestore } from './cupos.js';

const AHORA = new Date('2026-12-23T12:00:00.000Z');
const HORA = 3_600_000;

type DobleTx = {
  get: () => Promise<{ exists: boolean; data: () => unknown }>;
  set: (ref: unknown, datos: unknown) => void;
};

function dobleDe(
  runTransaction: (fn: (tx: DobleTx) => Promise<unknown>, opciones?: unknown) => Promise<unknown>,
): Firestore {
  const doc = { id: 'novuchat' };
  return {
    collection: () => ({ doc: () => doc }),
    runTransaction,
  } as unknown as Firestore;
}

function conDocumento(existe: boolean, datos: unknown, escritos: unknown[] = []) {
  return dobleDe((fn) =>
    fn({
      get: () => Promise.resolve({ exists: existe, data: () => datos }),
      set: (_ref, d) => {
        escritos.push(d);
      },
    }),
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('CupoFirestore sin emulador', () => {
  it('una transacción que nunca resuelve termina en INDISPONIBLE al vencer el límite', async () => {
    vi.useFakeTimers();
    const store = new CupoFirestore(dobleDe(() => new Promise(() => undefined)), 5_000);
    const pendiente = store.consumir('novuchat', AHORA, HORA, 60);
    await vi.advanceTimersByTimeAsync(5_000);
    const r = await pendiente;
    expect(esFallo(r)).toBe(true);
    if (esFallo(r)) {
      expect(r.error.tipo).toBe('INDISPONIBLE');
      expect(r.error.reintentable).toBe(true);
      expect(r.error.codigoProveedor).toBeNull();
    }
  });

  it('antes de vencer el límite sigue esperando', async () => {
    vi.useFakeTimers();
    const store = new CupoFirestore(dobleDe(() => new Promise(() => undefined)), 5_000);
    let resuelto = false;
    void store.consumir('novuchat', AHORA, HORA, 60).then(() => {
      resuelto = true;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(resuelto).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resuelto).toBe(true);
  });

  it('el código 14 es un fallo reintentable y el 7 no', async () => {
    const con = (code: number) =>
      new CupoFirestore(dobleDe(() => Promise.reject(Object.assign(new Error('secreto-interno'), { code }))));

    const caido = await con(14).consumir('novuchat', AHORA, HORA, 60);
    expect(esFallo(caido)).toBe(true);
    if (esFallo(caido)) {
      expect(caido.error.tipo).toBe('INDISPONIBLE');
      expect(caido.error.reintentable).toBe(true);
      expect(caido.error.codigoProveedor).toBe('14');
      expect(caido.error.mensaje).not.toContain('secreto-interno');
    }

    const denegado = await con(7).consumir('novuchat', AHORA, HORA, 60);
    expect(esFallo(denegado)).toBe(true);
    if (esFallo(denegado)) {
      expect(denegado.error.tipo).toBe('RESPUESTA_INVALIDA');
      expect(denegado.error.reintentable).toBe(false);
      expect(denegado.error.mensaje).not.toContain('secreto-interno');
    }
  });

  it.each([4, 8, 10])('el código %i también es reintentable', async (code) => {
    const store = new CupoFirestore(dobleDe(() => Promise.reject(Object.assign(new Error('x'), { code }))));
    const r = await store.consumir('novuchat', AHORA, HORA, 60);
    expect(esFallo(r) && r.error.reintentable).toBe(true);
  });

  it('un error sin código no es reintentable', async () => {
    const store = new CupoFirestore(dobleDe(() => Promise.reject(new Error('raro'))));
    const r = await store.consumir('novuchat', AHORA, HORA, 60);
    expect(esFallo(r) && !r.error.reintentable && r.error.codigoProveedor === null).toBe(true);
  });

  it('un documento corrupto es un fallo no reintentable y no escribe nada', async () => {
    const escritos: unknown[] = [];
    for (const corrupto of [{ marcas: 'no-es-lista' }, { otra: 1 }, { marcas: [-1] }, { marcas: [1.5] }, null]) {
      const r = await new CupoFirestore(conDocumento(true, corrupto, escritos)).consumir(
        'novuchat',
        AHORA,
        HORA,
        60,
      );
      expect(esFallo(r)).toBe(true);
      if (esFallo(r)) {
        expect(r.error.tipo).toBe('RESPUESTA_INVALIDA');
        expect(r.error.reintentable).toBe(false);
      }
    }
    expect(escritos).toEqual([]);
  });

  it('sin documento anota la primera marca; agotado no escribe', async () => {
    const escritos: unknown[] = [];
    const primero = await new CupoFirestore(conDocumento(false, undefined, escritos)).consumir(
      'novuchat',
      AHORA,
      HORA,
      1,
    );
    expect(primero).toEqual({ ok: true, valor: true });
    expect(escritos).toEqual([{ marcas: [AHORA.getTime()] }]);

    const lleno = await new CupoFirestore(
      conDocumento(true, { marcas: [AHORA.getTime() - 10] }, escritos),
    ).consumir('novuchat', AHORA, HORA, 1);
    expect(lleno).toEqual({ ok: true, valor: false });
    expect(escritos).toHaveLength(1);
  });
});
