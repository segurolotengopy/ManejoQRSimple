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

describe('CupoFirestore: cola por clave dentro del proceso', () => {
  type Pendiente = { resolver: () => void; rechazar: (e: unknown) => void };

  /** Un Firestore cuyas transacciones quedan abiertas hasta que el test las suelte. */
  function conTransaccionesManuales() {
    const iniciadas: string[] = [];
    const pendientes: Pendiente[] = [];
    let activas = 0;
    let maximoSimultaneas = 0;
    const db = {
      collection: () => ({ doc: (clave: string) => ({ id: clave }) }),
      runTransaction: (fn: (tx: DobleTx) => Promise<unknown>) => {
        activas += 1;
        maximoSimultaneas = Math.max(maximoSimultaneas, activas);
        let id = '';
        const tx: DobleTx = {
          get: (ref?: unknown) => {
            id = (ref as { id: string }).id;
            iniciadas.push(id);
            return Promise.resolve({ exists: false, data: () => undefined });
          },
          set: () => undefined,
        };
        return new Promise((resolver, rechazar) => {
          void fn(tx).then((r) => {
            pendientes.push({
              resolver: () => {
                activas -= 1;
                resolver(r);
              },
              rechazar: (e) => {
                activas -= 1;
                rechazar(e instanceof Error ? e : new Error('rechazo'));
              },
            });
          });
        });
      },
    } as unknown as Firestore;
    return { db, iniciadas, pendientes, maximo: () => maximoSimultaneas };
  }

  const vaciar = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };

  it('las llamadas de la misma clave se ejecutan de a una y en orden de llegada', async () => {
    const { db, iniciadas, pendientes, maximo } = conTransaccionesManuales();
    const store = new CupoFirestore(db, 60_000);
    const llamadas = [1, 2, 3].map((i) =>
      store.consumir('novuchat', new Date(AHORA.getTime() + i), HORA, 60),
    );
    await vaciar();
    expect(iniciadas).toEqual(['novuchat']);
    pendientes.shift()?.resolver();
    await vaciar();
    expect(iniciadas).toHaveLength(2);
    pendientes.shift()?.resolver();
    await vaciar();
    pendientes.shift()?.resolver();
    const resultados = await Promise.all(llamadas);
    expect(resultados.every((r) => r.ok)).toBe(true);
    expect(iniciadas).toHaveLength(3);
    expect(maximo()).toBe(1);
  });

  it('las claves distintas no se esperan entre sí', async () => {
    const { db, iniciadas, pendientes } = conTransaccionesManuales();
    const store = new CupoFirestore(db, 60_000);
    const a = store.consumir('uno', AHORA, HORA, 60);
    const b = store.consumir('otro', AHORA, HORA, 60);
    await vaciar();
    expect([...iniciadas].sort()).toEqual(['otro', 'uno']);
    for (const p of pendientes) {
      p.resolver();
    }
    await Promise.all([a, b]);
  });

  it('un fallo no bloquea las llamadas siguientes y la cola se limpia', async () => {
    const { db, iniciadas, pendientes } = conTransaccionesManuales();
    const store = new CupoFirestore(db, 60_000);
    const primera = store.consumir('novuchat', AHORA, HORA, 60);
    const segunda = store.consumir('novuchat', new Date(AHORA.getTime() + 1), HORA, 60);
    await vaciar();
    pendientes.shift()?.rechazar(Object.assign(new Error('x'), { code: 14 }));
    expect(esFallo(await primera)).toBe(true);
    await vaciar();
    expect(iniciadas).toHaveLength(2);
    pendientes.shift()?.resolver();
    expect(await segunda).toEqual({ ok: true, valor: true });
    await vaciar();
    expect(store.clavesEnCola).toBe(0);
  });

  it('la limpieza de una llamada no borra la cola de las que vinieron después', async () => {
    const { db, iniciadas, pendientes, maximo } = conTransaccionesManuales();
    const store = new CupoFirestore(db, 60_000);
    const a = store.consumir('novuchat', AHORA, HORA, 60);
    const b = store.consumir('novuchat', new Date(AHORA.getTime() + 1), HORA, 60);
    await vaciar();
    expect(iniciadas).toHaveLength(1);

    // A termina y B arranca; la limpieza de A corre mientras B sigue en curso.
    pendientes.shift()?.resolver();
    await a;
    await vaciar();
    expect(iniciadas).toHaveLength(2);

    // C llega con B todavía en curso: tiene que esperar a B, no arrancar ya.
    const c = store.consumir('novuchat', new Date(AHORA.getTime() + 2), HORA, 60);
    await vaciar();
    expect(iniciadas).toHaveLength(2);

    pendientes.shift()?.resolver();
    await b;
    await vaciar();
    expect(iniciadas).toHaveLength(3);
    pendientes.shift()?.resolver();
    expect((await c).ok).toBe(true);
    expect(maximo()).toBe(1);
    await vaciar();
    expect(store.clavesEnCola).toBe(0);
  });

  it('el límite cuenta desde que la llamada empieza a ejecutarse, no desde que espera', async () => {
    vi.useFakeTimers();
    const { db } = conTransaccionesManuales();
    const store = new CupoFirestore(db, 5_000);
    // La primera nunca se suelta: vence a los 5 s. La segunda esperó 5 s en la cola.
    const primera = store.consumir('novuchat', AHORA, HORA, 60);
    let segundaResuelta = false;
    const segunda = store.consumir('novuchat', AHORA, HORA, 60).then((r) => {
      segundaResuelta = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(esFallo(await primera)).toBe(true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(segundaResuelta).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const r = await segunda;
    expect(esFallo(r) && r.error.tipo).toBe('INDISPONIBLE');
  });

  it('con el contador caído, los que esperaron de más salen sin abrir transacción', async () => {
    vi.useFakeTimers();
    let abiertas = 0;
    const db = dobleDe(() => {
      abiertas += 1;
      return new Promise(() => undefined);
    });
    const store = new CupoFirestore(db, 5_000);
    const llamadas = Array.from({ length: 10 }, () => store.consumir('novuchat', AHORA, HORA, 60));
    let resueltas = 0;
    for (const llamada of llamadas) {
      void llamada.then(() => {
        resueltas += 1;
      });
    }

    // Peor caso ≈ 2 × límite, no 10 × límite.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(resueltas).toBe(10);
    const resultados = await Promise.all(llamadas);
    expect(resultados.every((r) => esFallo(r) && r.error.tipo === 'INDISPONIBLE' && r.error.reintentable)).toBe(
      true,
    );
    expect(abiertas).toBe(2);
    await vaciar();
    expect(store.clavesEnCola).toBe(0);
  });

  it('si la lectura responde después del límite, no se escribe', async () => {
    vi.useFakeTimers();
    let cuerpo: Promise<unknown> | undefined;
    const escritos: unknown[] = [];
    const db = dobleDe((fn) => {
      cuerpo = fn({
        get: () =>
          new Promise((resolver) => {
            setTimeout(() => {
              resolver({ exists: false, data: () => undefined });
            }, 6_000);
          }),
        set: (_ref, d) => {
          escritos.push(d);
        },
      });
      return cuerpo;
    });
    const pendiente = new CupoFirestore(db, 5_000).consumir('novuchat', AHORA, HORA, 60);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(esFallo(await pendiente)).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await cuerpo;
    expect(escritos).toEqual([]);
  });

  it('el reintento de una transacción ya vencida no lee ni escribe', async () => {
    vi.useFakeTimers();
    let cuerpo: ((tx: DobleTx) => Promise<unknown>) | undefined;
    const db = dobleDe((fn) => {
      cuerpo = fn;
      return new Promise(() => undefined);
    });
    const pendiente = new CupoFirestore(db, 5_000).consumir('novuchat', AHORA, HORA, 60);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(esFallo(await pendiente)).toBe(true);

    let lecturas = 0;
    let escrituras = 0;
    expect(cuerpo).toBeDefined();
    await cuerpo?.({
      get: () => {
        lecturas += 1;
        return Promise.resolve({ exists: false, data: () => undefined });
      },
      set: () => {
        escrituras += 1;
      },
    });
    expect(lecturas).toBe(0);
    expect(escrituras).toBe(0);
  });

  it('tras un vencimiento, una llamada nueva de la misma clave funciona', async () => {
    vi.useFakeTimers();
    let abiertas = 0;
    const db = dobleDe((fn) => {
      abiertas += 1;
      if (abiertas === 1) return new Promise(() => undefined);
      return fn({
        get: () => Promise.resolve({ exists: false, data: () => undefined }),
        set: () => undefined,
      });
    });
    const store = new CupoFirestore(db, 5_000);
    const primera = store.consumir('novuchat', AHORA, HORA, 60);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(esFallo(await primera)).toBe(true);

    expect(await store.consumir('novuchat', AHORA, HORA, 60)).toEqual({ ok: true, valor: true });
    await vaciar();
    expect(store.clavesEnCola).toBe(0);
  });

  it('una excepción inesperada al empezar es un fallo y no rompe la cola', async () => {
    let llamadas = 0;
    const db = {
      collection: () => {
        llamadas += 1;
        if (llamadas === 1) throw new Error('boom');
        return { doc: () => ({ id: 'x' }) };
      },
      runTransaction: (fn: (tx: DobleTx) => Promise<unknown>) =>
        fn({
          get: () => Promise.resolve({ exists: false, data: () => undefined }),
          set: () => undefined,
        }),
    } as unknown as Firestore;
    const store = new CupoFirestore(db);
    expect(esFallo(await store.consumir('novuchat', AHORA, HORA, 60))).toBe(true);
    expect(await store.consumir('novuchat', AHORA, HORA, 60)).toEqual({ ok: true, valor: true });
    await vaciar();
    expect(store.clavesEnCola).toBe(0);
  });
});
