/**
 * El cupo contra el **emulador** de Firestore (`npm run test:emulador`).
 *
 * Prueba lo que un doble no puede: que la transacción realmente impide pasar
 * del máximo con pedidos simultáneos desde dos instancias, y que el cupo
 * sobrevive a "reiniciar la API" (otro `CupoFirestore` sobre otra app).
 */

import { CASOS_CUPO, esExito, esFallo } from '@mqs/qr-core';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BaseDeEmuladorDePruebas } from './base-de-pruebas.js';
import { COLECCION_CUPOS, CupoFirestore } from './cupos.js';

const AHORA = new Date('2026-12-23T12:00:00.000Z');
const HORA = 3_600_000;

let app: App;
let otraApp: App;
let db: Firestore;
let otraDb: Firestore;
let base: BaseDeEmuladorDePruebas;

beforeAll(async () => {
  const emulador = process.env['FIRESTORE_EMULATOR_HOST'];
  if (emulador === undefined || emulador === '') {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST no está definida. Estos tests solo corren contra el ' +
        'emulador: usá `npm run test:emulador`.',
    );
  }
  const sufijo = String(Date.now());
  app = initializeApp({ projectId: 'manejoqrsimple' }, `cupo-a-${sufijo}`);
  otraApp = initializeApp({ projectId: 'manejoqrsimple' }, `cupo-b-${sufijo}`);
  db = getFirestore(app);
  otraDb = getFirestore(otraApp);
  base = new BaseDeEmuladorDePruebas(db);
  await base.verificar();
});

afterAll(async () => {
  await base.cerrar();
  await deleteApp(app);
  await deleteApp(otraApp);
});

beforeEach(async () => {
  await base.limpiar();
});

describe('contrato de CupoStore contra Firestore real', () => {
  it.each(CASOS_CUPO)('CupoStore — $nombre', async ({ ejecutar }) => {
    await expect(ejecutar(new CupoFirestore(db))).resolves.toBeUndefined();
  });
});

describe('CupoFirestore', () => {
  it('el cupo agotado sobrevive a una instancia nueva sobre otra conexión', async () => {
    const antes = new CupoFirestore(db);
    for (let i = 0; i < 3; i += 1) {
      const r = await antes.consumir('persistente', new Date(AHORA.getTime() + i), HORA, 3);
      expect(r).toEqual({ ok: true, valor: true });
    }
    const reiniciada = new CupoFirestore(otraDb);
    const r = await reiniciada.consumir('persistente', new Date(AHORA.getTime() + 10), HORA, 3);
    expect(r).toEqual({ ok: true, valor: false });
  });

  it('seis pedidos simultáneos desde dos instancias con máximo 3 nunca admiten más de 3', async () => {
    const a = new CupoFirestore(db, 20_000);
    const b = new CupoFirestore(otraDb, 20_000);
    const resultados = await Promise.all(
      [a, b, a, b, a, b].map((store, i) =>
        store.consumir('concurrente', new Date(AHORA.getTime() + i), HORA, 3),
      ),
    );
    const dentro = resultados.filter((r) => esExito(r) && r.valor).length;
    expect(dentro).toBeLessThanOrEqual(3);

    // Hasta llegar a 3 (por si la contención hizo fallar alguno), en secuencia.
    let siguiente = 100;
    for (let i = 0; i < 10; i += 1) {
      const r = await a.consumir('concurrente', new Date(AHORA.getTime() + siguiente), HORA, 3);
      siguiente += 1;
      if (esExito(r) && !r.valor) break;
    }
    const doc = await db.collection(COLECCION_CUPOS).doc('concurrente').get();
    const marcas: unknown = doc.data()?.['marcas'];
    expect(Array.isArray(marcas) ? marcas.length : -1).toBe(3);
  });

  it('una ráfaga de 20 pedidos de una instancia con el límite por defecto entra completa', async () => {
    // Regresión: sin cola por clave, las transacciones se pisaban, vencían los
    // 5 s, daban 503 y gastaban lugares sin emitir nada.
    const store = new CupoFirestore(db);
    const resultados = await Promise.all(
      Array.from({ length: 20 }, (_, i) => store.consumir('rafaga', new Date(AHORA.getTime() + i), HORA, 60)),
    );
    expect(resultados.filter((r) => esExito(r) && r.valor)).toHaveLength(20);
    const doc = await db.collection(COLECCION_CUPOS).doc('rafaga').get();
    const marcas: unknown = doc.data()?.['marcas'];
    expect(Array.isArray(marcas) ? marcas.length : -1).toBe(20);
  });

  it('10 pedidos simultáneos desde 2 instancias (5 cada una) terminan sin fallos', async () => {
    const a = new CupoFirestore(db);
    const b = new CupoFirestore(otraDb);
    const resultados = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        (i % 2 === 0 ? a : b).consumir('dos-instancias', new Date(AHORA.getTime() + i), HORA, 60),
      ),
    );
    const fallos = resultados.filter((r) => esFallo(r)).length;
    expect(fallos).toBe(0);
    expect(resultados.filter((r) => esExito(r) && r.valor)).toHaveLength(10);
    const doc = await db.collection(COLECCION_CUPOS).doc('dos-instancias').get();
    const marcas: unknown = doc.data()?.['marcas'];
    expect(Array.isArray(marcas) ? marcas.length : -1).toBe(10);
  });

  it('un documento corrupto da fallo y queda intacto', async () => {
    const ref = db.collection(COLECCION_CUPOS).doc('corrupto');
    await ref.set({ marcas: 'basura' });
    const r = await new CupoFirestore(db).consumir('corrupto', AHORA, HORA, 3);
    expect(esFallo(r)).toBe(true);
    if (esFallo(r)) {
      expect(r.error.tipo).toBe('RESPUESTA_INVALIDA');
      expect(r.error.reintentable).toBe(false);
    }
    expect((await ref.get()).data()).toEqual({ marcas: 'basura' });
  });
});
