/**
 * El aviso contra el **emulador** de Firestore (`npm run test:emulador`).
 *
 * `BaseDeEmuladorDePruebas` solo se usa como guarda: su `limpiar()` borra
 * colecciones enteras y aquí se borra únicamente lo que esta prueba creó.
 * Importar `@mqs/firestore-store` se permite en la prueba, no en el paquete.
 */

import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BaseDeEmuladorDePruebas } from '@mqs/firestore-store';

import { crearAlmacenFirestore } from './almacen.js';
import { crearFiltroDeIps } from './ips.js';
import { crearReceptor } from './receptor.js';

const SECRETO = 's'.repeat(43);
const IP = '203.0.113.5';
const T0 = new Date('2026-12-07T12:00:00.000Z');
const QR_ID = String(Date.now());
const VOUCHER = 'PRUEBA0001';
const COBRO = `cobro-bnb-aviso-${QR_ID}`;

let app: App;
let db: Firestore;
let verificada = false;

const refAviso = () => db.collection('avisosBnb').doc(`${QR_ID}_${VOUCHER}`);
const refCobro = () => db.collection('cobros').doc(COBRO);
const refEvidencia = () => refCobro().collection('evidencia').doc('1');

async function fotoDelCobro() {
  const evidencia = await refCobro().collection('evidencia').get();
  const cobro = await refCobro().get();
  return {
    cobro: [cobro.data(), cobro.updateTime],
    evidencia: evidencia.docs.map((d) => [d.id, d.data(), d.updateTime]),
  };
}

beforeAll(async () => {
  const emulador = process.env['FIRESTORE_EMULATOR_HOST'];
  if (emulador === undefined || emulador === '') {
    throw new Error('FIRESTORE_EMULATOR_HOST no está definida. Estos tests solo corren contra el emulador.');
  }
  app = initializeApp({ projectId: 'manejoqrsimple' }, `bnb-aviso-${QR_ID}`);
  db = getFirestore(app);
  await new BaseDeEmuladorDePruebas(db).verificar();
  verificada = true;
});

afterAll(async () => {
  if (verificada) {
    await refEvidencia().delete();
    await refCobro().delete();
    await refAviso().delete();
  }
  await deleteApp(app);
});

describe('aviso del BNB sobre Firestore', () => {
  it('guarda un solo documento y deja el cobro y su evidencia idénticos', async () => {
    await refCobro().set({ estado: 'ENVIADO', montoCentavos: 100, proveedorQrId: QR_ID });
    await refEvidencia().set({ hacia: 'ENVIADO', en: Timestamp.fromDate(T0) });
    const antes = await fotoDelCobro();

    let instante = T0.getTime();
    const recibir = crearReceptor({
      almacen: crearAlmacenFirestore(db),
      ipPermitida: crearFiltroDeIps({ ips: [IP] }),
      obtenerSecreto: () => SECRETO,
      ahora: () => new Date(instante++),
      registrar: () => undefined,
    });
    const peticion = {
      metodo: 'POST',
      ruta: `/${SECRETO}/ReceiveNotification`,
      contentType: 'application/json',
      xForwardedFor: IP,
      rawBody: Buffer.from(
        JSON.stringify({
          QRId: QR_ID,
          VoucherId: VOUCHER,
          TransactionDateTime: '19/10/2020 17:30:15',
          Gloss: COBRO,
        }),
      ),
    };

    await expect(recibir(peticion)).resolves.toMatchObject({ status: 200 });
    await expect(recibir(peticion)).resolves.toMatchObject({ status: 200 });

    const guardados = await db.collection('avisosBnb').where('qrId', '==', QR_ID).get();
    expect(guardados.size).toBe(1);
    expect(guardados.docs[0]?.data()).toStrictEqual({
      qrId: QR_ID,
      voucherId: VOUCHER,
      transactionDateTime: '19/10/2020 17:30:15',
      originName: null,
      recibidoEn: Timestamp.fromDate(T0),
    });
    expect(await fotoDelCobro()).toStrictEqual(antes);
  });
});
