import { CASOS_PAYMENT_WATCHER, CASOS_QR_PROVIDER, esExito, type SolicitudQr } from '@mqs/qr-core';
import { describe, expect, it } from 'vitest';

import { AHORA, armarBnb, filaPagada } from './pruebas/banco-falso.js';

const solicitud: SolicitudQr = {
  cobroId: 'cobro-1',
  montoCentavos: 12_345 as SolicitudQr['montoCentavos'],
  venceEn: new Date(AHORA.getTime() + 12 * 3_600_000),
  concepto: 'Pago de prueba',
  qrVersion: 1,
  origenEsperado: 'api-bnb',
};

describe('tests de contrato de qr-core contra el adaptador del BNB', () => {
  it.each(CASOS_QR_PROVIDER)('QrProvider — $nombre', async ({ ejecutar }) => {
    await expect(ejecutar(armarBnb().proveedor)).resolves.toBeUndefined();
  });

  it.each(CASOS_PAYMENT_WATCHER)('PaymentWatcher — $nombre', async ({ ejecutar }) => {
    await expect(ejecutar(armarBnb().watcher)).resolves.toBeUndefined();
  });
});

describe('emitir', () => {
  it('manda uso único, monto en bolivianos y sin datos adicionales', async () => {
    const { proveedor, banco } = armarBnb(() => Promise.resolve('archivo:51.png'));
    const r = await proveedor.emitir(solicitud);

    expect(banco.llamadas('getQRWithImageAsync')[0]?.cuerpo).toEqual({
      currency: 'BOB',
      gloss: 'Pago de prueba',
      amount: 123.45,
      singleUse: true,
      expirationDate: '2026-08-27',
      destinationAccountId: '1',
    });
    expect(esExito(r) && r.valor).toMatchObject({
      referenciaProveedor: '51',
      origen: 'api-bnb',
      imagenRef: 'archivo:51.png',
    });
  });

  it('rechaza más de 24 horas sin llamar al banco', async () => {
    const { proveedor, banco } = armarBnb();
    const r = await proveedor.emitir({ ...solicitud, venceEn: new Date(AHORA.getTime() + 25 * 3_600_000) });
    expect(esExito(r)).toBe(false);
    expect(banco.peticiones).toEqual([]);
  });

  it('si el banco dice success:false no hay QR', async () => {
    const { proveedor, banco } = armarBnb();
    banco.forzar('getQRWithImageAsync', { id: 0, success: false, message: 'detalle del banco' });
    const r = await proveedor.emitir(solicitud);
    expect(!esExito(r) && r.error.tipo).toBe('RECHAZADO_POR_PROVEEDOR');
    expect(!esExito(r) && r.error.mensaje).not.toContain('detalle del banco');
  });
});

describe('anular: nunca da por anulado un QR pagado', () => {
  function con(statusId: number) {
    const armado = armarBnb();
    armado.banco.estados.set(51, { statusId, voucherId: null });
    return armado;
  }

  it('pagado: falla aunque la cancelación diga que sí', async () => {
    const { proveedor, banco } = con(2);
    banco.forzar('CancelQRByIdAsync', { success: true, message: null });
    expect(esExito(await proveedor.anular('51'))).toBe(false);
  });

  it('expirado: éxito aunque la cancelación sea rechazada', async () => {
    const { proveedor, banco } = con(3);
    banco.forzar('CancelQRByIdAsync', { success: false, message: null });
    expect(esExito(await proveedor.anular('51'))).toBe(true);
  });

  it('rechazada y sin usar: falla y se reintentará', async () => {
    const { proveedor, banco } = con(1);
    banco.forzar('CancelQRByIdAsync', { success: false, message: null });
    expect(esExito(await proveedor.anular('51'))).toBe(false);
  });

  it('aceptada pero sin poder comprobar: falla reintentable', async () => {
    const { proveedor, banco } = con(1);
    banco.forzar('getQRStatusAsync', {}, 503);
    const r = await proveedor.anular('51');
    expect(!esExito(r) && r.error).toMatchObject({ tipo: 'INDISPONIBLE', reintentable: true });
  });

  it('una referencia que no es del BNB no llega al banco', async () => {
    const { proveedor, banco } = armarBnb();
    expect(esExito(await proveedor.anular('qr-baneco-1'))).toBe(false);
    expect(banco.peticiones).toEqual([]);
  });
});

describe('consultarCobro', () => {
  function pagado(fila = filaPagada(), dia = '2026-08-27') {
    const armado = armarBnb();
    armado.banco.estados.set(51, { statusId: 2, voucherId: 'AB12CD34EF' });
    armado.banco.listas.set(dia, [fila]);
    return armado;
  }

  it('arma la detección con monto y hora de la lista, sin datos de más', async () => {
    const r = await pagado().watcher.consultarCobro('51');
    expect(esExito(r) && r.valor).toEqual({
      idDeduplicacion: 'bnb:51:AB12CD34EF',
      montoCentavos: 12_345,
      ocurridoEn: new Date('2026-08-27T11:30:00.000Z'),
      origen: 'watcher-bnb',
      referencia: 'Pago de prueba',
    });
    expect(JSON.stringify(r)).not.toContain('NO DEBE SALIR');
  });

  it('mira el día del vencimiento y los dos anteriores', async () => {
    const { watcher, banco } = pagado(filaPagada(), '2026-08-26');
    expect(esExito(await watcher.consultarCobro('51'))).toBe(true);
    expect(banco.llamadas('getQRbyGenerationDateAsync').map((p) => p.cuerpo)).toEqual([
      { generationDate: '2026-08-28' },
      { generationDate: '2026-08-27' },
      { generationDate: '2026-08-26' },
    ]);
  });

  it.each([1, 3])('estado %i: sin pago', async (statusId) => {
    const { watcher, banco } = armarBnb();
    banco.estados.set(51, { statusId, voucherId: null });
    expect(await watcher.consultarCobro('51')).toEqual({ ok: true, valor: null });
  });

  it.each([0, 4, 9])('estado %i: respuesta inválida, nunca pagado', async (statusId) => {
    const { watcher, banco } = armarBnb();
    banco.estados.set(51, { statusId, voucherId: 'AB12CD34EF' });
    const r = await watcher.consultarCobro('51');
    expect(!esExito(r) && r.error.tipo).toBe('RESPUESTA_INVALIDA');
  });

  it.each([null, '0', 'corto'])('usado con código %s: no hay detección', async (voucherId) => {
    const { watcher, banco } = armarBnb();
    banco.estados.set(51, { statusId: 2, voucherId });
    expect(esExito(await watcher.consultarCobro('51'))).toBe(false);
  });

  it('usado pero ausente de las listas: reintentable', async () => {
    const { watcher } = pagado(filaPagada({ id: 99 }));
    const r = await watcher.consultarCobro('51');
    expect(!esExito(r) && r.error).toMatchObject({ tipo: 'RESPUESTA_INVALIDA', reintentable: true });
  });

  it.each([{ voucherId: 'ZZ99YY88XX' }, { statusId: 1 }])(
    'una fila que no coincide (%o) no es el pago',
    async (cambio) => {
      const r = await pagado(filaPagada(cambio)).watcher.consultarCobro('51');
      expect(!esExito(r) && r.error).toMatchObject({ reintentable: true });
    },
  );

  it('repetido en dos días: no se elige uno', async () => {
    const { watcher, banco } = pagado();
    banco.listas.set('2026-08-26', [filaPagada()]);
    const r = await watcher.consultarCobro('51');
    expect(!esExito(r) && r.error).toMatchObject({ reintentable: false });
  });

  it.each([
    { currency: 'USD' },
    { amount: 1.005 },
    { transactionDate: '0001-01-01T00:00:00' },
    { transactionDate: '2026-08-27T11:30:00' }, // si fuera UTC leído como Bolivia, queda en el futuro
    { transactionDate: '2026-02-31T07:00:00' },
  ])('fila %o: no hay detección', async (cambio) => {
    const r = await pagado(filaPagada(cambio)).watcher.consultarCobro('51');
    expect(esExito(r)).toBe(false);
  });

  it.each([
    [1, 100],
    [1.5, 150],
    [0.01, 1],
  ])('monto %s → %i centavos', async (amount, centavos) => {
    const r = await pagado(filaPagada({ amount })).watcher.consultarCobro('51');
    expect(esExito(r) && r.valor?.montoCentavos).toBe(centavos);
  });
});

describe('listarAbonosDelDia', () => {
  it('solo los usados, y corta el día si uno no se entiende', async () => {
    const { watcher, banco } = armarBnb();
    banco.listas.set('2026-08-27', [filaPagada(), filaPagada({ id: 52, statusId: 1, voucherId: null })]);
    const dia = new Date('2026-08-27T12:00:00.000Z');
    const r = await watcher.listarAbonosDelDia(dia);
    expect(esExito(r) && r.valor.map((d) => d.idDeduplicacion)).toEqual(['bnb:51:AB12CD34EF']);

    banco.listas.set('2026-08-27', [filaPagada(), filaPagada({ id: 52, currency: 'USD' })]);
    expect(esExito(await watcher.listarAbonosDelDia(dia))).toBe(false);
  });
});
