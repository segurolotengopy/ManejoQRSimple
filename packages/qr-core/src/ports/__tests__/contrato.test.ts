/**
 * Corre los casos de contrato contra los adaptadores en memoria.
 *
 * `baneco-gateway` y `yape-scraper` importarán estos mismos casos desde
 * `@mqs/qr-core` y los correrán contra sus fixtures grabadas. Si un caso pasa
 * acá y falla allá, el problema es del adaptador, no del contrato.
 */

import { describe, expect, it } from 'vitest';

import { esExito } from '../../comun/resultado.js';
import {
  CASOS_ABONOS_SIN_CONCILIAR,
  CASOS_AVISOS,
  CASOS_COBRO_REPOSITORY,
  CASOS_CUPO,
  CASOS_EVIDENCE_STORE,
  CASOS_PAYMENT_WATCHER,
  CASOS_QR_PROVIDER,
  INSTANTE_DE_CONTRATO,
} from '../contrato.js';
import {
  AbonosSinConciliarEnMemoria,
  AvisosEnMemoria,
  CobroRepositoryEnMemoria,
  CupoEnMemoria,
  EvidenceStoreEnMemoria,
  PaymentWatcherEnMemoria,
  QrProviderEnMemoria,
  QrProviderSimulado,
} from '../mocks.js';
import type { SolicitudQr } from '../puertos.js';

describe('contrato de QrProvider', () => {
  it.each(CASOS_QR_PROVIDER)('$nombre', async ({ ejecutar }) => {
    await expect(
      ejecutar(new QrProviderEnMemoria(() => INSTANTE_DE_CONTRATO)),
    ).resolves.toBeUndefined();
  });
});

describe('contrato de QrProvider (QrProviderSimulado)', () => {
  it.each(CASOS_QR_PROVIDER)('$nombre', async ({ ejecutar }) => {
    await expect(
      ejecutar(new QrProviderSimulado(() => INSTANTE_DE_CONTRATO)),
    ).resolves.toBeUndefined();
  });

  it('no anula un QR que no emitió un simulador: rechazo no reintentable, sin tocarlo', async () => {
    const proveedor = new QrProviderSimulado(() => INSTANTE_DE_CONTRATO);
    const r = await proveedor.anular('qr-de-un-banco-real');
    expect(r).toMatchObject({ ok: false, error: { tipo: 'RECHAZADO_POR_PROVEEDOR', reintentable: false } });
    expect(proveedor.estaAnulado('qr-de-un-banco-real')).toBe(false);
    // No filtra la referencia en el mensaje.
    expect(JSON.stringify(r)).not.toContain('qr-de-un-banco-real');
  });

  it('sí anula los que emitió', async () => {
    const proveedor = new QrProviderSimulado(() => INSTANTE_DE_CONTRATO);
    const emitido = await proveedor.emitir({
      cobroId: 'cobro-contrato',
      montoCentavos: 12_345 as SolicitudQr['montoCentavos'],
      venceEn: new Date(INSTANTE_DE_CONTRATO.getTime() + 3_600_000),
      concepto: 'Prueba',
      qrVersion: 1,
      origenEsperado: 'simulado',
    });
    if (!esExito(emitido)) throw new Error('debería emitir');
    expect(esExito(await proveedor.anular(emitido.valor.referenciaProveedor))).toBe(true);
    expect(proveedor.estaAnulado(emitido.valor.referenciaProveedor)).toBe(true);
  });

  it('emite con origen simulado aunque se le pida api-baneco', async () => {
    const proveedor = new QrProviderSimulado(() => INSTANTE_DE_CONTRATO);
    const r = await proveedor.emitir({
      cobroId: 'cobro-contrato',
      montoCentavos: 12_345 as SolicitudQr['montoCentavos'],
      venceEn: new Date(INSTANTE_DE_CONTRATO.getTime() + 3_600_000),
      concepto: 'Prueba',
      qrVersion: 1,
      origenEsperado: 'api-baneco',
    });
    expect(esExito(r) && r.valor.origen).toBe('simulado');
  });
});

describe('contrato de PaymentWatcher', () => {
  it.each(CASOS_PAYMENT_WATCHER)('$nombre', async ({ ejecutar }) => {
    await expect(ejecutar(new PaymentWatcherEnMemoria())).resolves.toBeUndefined();
  });
});

describe('contrato de EvidenceStore', () => {
  it.each(CASOS_EVIDENCE_STORE)('$nombre', async ({ ejecutar }) => {
    await expect(ejecutar(new EvidenceStoreEnMemoria())).resolves.toBeUndefined();
  });
});

describe('contrato de CobroRepository', () => {
  it.each(CASOS_COBRO_REPOSITORY)('$nombre', async ({ ejecutar }) => {
    await expect(ejecutar(new CobroRepositoryEnMemoria())).resolves.toBeUndefined();
  });
});

describe('contrato de AbonosSinConciliarStore', () => {
  it.each(CASOS_ABONOS_SIN_CONCILIAR)('$nombre', async ({ ejecutar }) => {
    await expect(ejecutar(new AbonosSinConciliarEnMemoria())).resolves.toBeUndefined();
  });
});

describe('contrato de AvisosStore', () => {
  it.each(CASOS_AVISOS)('$nombre', async ({ ejecutar }) => {
    await expect(ejecutar(new AvisosEnMemoria())).resolves.toBeUndefined();
  });
});

describe('contrato de CupoStore', () => {
  it.each(CASOS_CUPO)('$nombre', async ({ ejecutar }) => {
    await expect(ejecutar(new CupoEnMemoria())).resolves.toBeUndefined();
  });
});

describe('los casos de contrato detectan un adaptador que los incumple', () => {
  it('falla si el watcher devuelve error en vez de null para algo desconocido', async () => {
    // Un contrato que no puede fallar no prueba nada: acá se verifica que sí falla.
    const watcherMalo = {
      consultarCobro: () =>
        Promise.resolve({
          ok: false as const,
          error: {
            tipo: 'INDISPONIBLE' as const,
            mensaje: 'boom',
            reintentable: true,
            codigoProveedor: null,
          },
        }),
      listarAbonosDelDia: () => Promise.resolve({ ok: true as const, valor: [] }),
    };
    const caso = CASOS_PAYMENT_WATCHER[0];
    expect(caso).toBeDefined();
    await expect(caso?.ejecutar(watcherMalo)).rejects.toThrow(/contrato incumplido/);
  });

  it('falla si el EvidenceStore pisa registros en vez de agregarlos', async () => {
    const storeMalo = new (class {
      private ultimo: unknown = null;
      agregar(registro: unknown) {
        this.ultimo = registro; // pisa en vez de agregar
        return Promise.resolve({ ok: true as const, valor: undefined });
      }
      listarDeCobro() {
        return Promise.resolve({
          ok: true as const,
          valor: this.ultimo === null ? [] : [this.ultimo],
        });
      }
    })();
    const caso = CASOS_EVIDENCE_STORE[0];
    expect(caso).toBeDefined();
    await expect(caso?.ejecutar(storeMalo as never)).rejects.toThrow(/deben coexistir/);
  });
});
