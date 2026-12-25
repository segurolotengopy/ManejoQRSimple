/**
 * El paso de avisos del satélite: qué deja en el log y qué no.
 *
 * Las decisiones de entrega están probadas en `qr-core`; acá se prueba lo que
 * este proceso agrega: que un consumidor sin destino (posible typo) y un aviso
 * inconsistente no pasen en silencio, y que una vuelta vacía no ensucie el log.
 */

import {
  AvisosEnMemoria,
  CobroRepositoryEnMemoria,
  EvidenceStoreEnMemoria,
  MessagingProviderEnMemoria,
  NotificadorEnMemoria,
  NotificadorSinDestinos,
  POLITICA_POR_DEFECTO,
  PaymentWatcherEnMemoria,
  QrProviderEnMemoria,
  centavos,
  emitirQr,
  esExito,
  registrarDeteccion,
  verificarPago,
  type Cobro,
  type DepsAviso,
  type ErrorPuerto,
  type NotificadorConsumidor,
  type Resultado,
} from '@mqs/qr-core';
import { describe, expect, it } from 'vitest';

import { pasoDeAvisos } from './avisos.js';

const T0 = new Date('2026-12-23T12:00:00.000Z');
const AHORA = new Date(T0.getTime() + 3_600_000);
const REFERENCIA = 'mock-qr-000001';

function monto(valor: number) {
  const r = centavos(valor);
  if (!esExito(r)) throw new Error('monto inválido');
  return r.valor;
}

function unCobroDeConsumidor(): Cobro {
  return {
    id: 'cobro-1',
    proveedor: 'baneco',
    cuentaCobro: 'cuenta-a',
    estado: 'BORRADOR',
    montoCentavos: monto(12_345),
    moneda: 'BOB',
    qrVersion: 0,
    qrVigente: null,
    creadoEn: T0,
    telefonoCliente: null,
    concepto: 'Cobro de prueba',
    consumidor: { consumidorId: 'novuchat', referenciaExterna: 'ref-0001' },
  };
}

function armar(notificador: NotificadorConsumidor, avisos = new AvisosEnMemoria()) {
  const evidencia = new EvidenceStoreEnMemoria();
  const cobros = new CobroRepositoryEnMemoria(evidencia);
  const watcher = new PaymentWatcherEnMemoria();
  const deps = {
    cobros,
    evidencia,
    avisos,
    qr: new QrProviderEnMemoria(() => T0),
    watcher,
    mensajeria: new MessagingProviderEnMemoria(),
    politica: POLITICA_POR_DEFECTO,
  };
  const depsAviso: DepsAviso = { cobros, evidencia, avisos, notificador };
  return { deps, watcher, depsAviso };
}

async function confirmarUno(
  deps: ReturnType<typeof armar>['deps'],
  watcher: PaymentWatcherEnMemoria,
): Promise<void> {
  const emitido = await emitirQr(deps, unCobroDeConsumidor(), new Date(T0.getTime() + 72 * 3_600_000), T0);
  if (!esExito(emitido)) throw new Error('emitir debería funcionar');
  watcher.cargarAbono(
    REFERENCIA,
    registrarDeteccion({
      idDeduplicacion: `baneco:${REFERENCIA}:tx-1`,
      montoCentavos: monto(12_345),
      ocurridoEn: new Date(T0.getTime() + 1_800_000),
      origen: 'watcher-baneco',
      referencia: null,
    }),
  );
  const verificado = await verificarPago(deps, emitido.valor, new Date(T0.getTime() + 1_900_000));
  if (!esExito(verificado) || verificado.valor.tipo !== 'CONFIRMADO') throw new Error('debería confirmar');
}

function recolector() {
  const lineas: { nivel: string; texto: string }[] = [];
  return { lineas, registrar: (nivel: string, texto: string) => void lineas.push({ nivel, texto }) };
}

describe('pasoDeAvisos()', () => {
  it('una vuelta sin nada que avisar no deja nada en el log', async () => {
    const { depsAviso } = armar(new NotificadorEnMemoria());
    const { lineas, registrar } = recolector();
    await pasoDeAvisos(depsAviso, AHORA, registrar);
    expect(lineas).toEqual([]);
  });

  it('un aviso entregado deja el resumen y ningún reclamo', async () => {
    const { deps, watcher, depsAviso } = armar(new NotificadorEnMemoria());
    await confirmarUno(deps, watcher);
    const { lineas, registrar } = recolector();
    await pasoDeAvisos(depsAviso, AHORA, registrar);
    expect(lineas).toHaveLength(1);
    expect(lineas[0]?.nivel).toBe('info');
    expect(lineas[0]?.texto).toContain('entregados=1');
  });

  it('un consumidor sin destino se nombra: puede ser una variable con el nombre mal escrito', async () => {
    const { deps, watcher, depsAviso } = armar(new NotificadorSinDestinos());
    await confirmarUno(deps, watcher);
    const { lineas, registrar } = recolector();
    await pasoDeAvisos(depsAviso, AHORA, registrar);
    expect(lineas.some((l) => l.nivel === 'aviso' && l.texto.includes('"novuchat" sin destino de aviso'))).toBe(true);
  });

  it('un aviso que el cobro ya no sostiene se registra como error, no pasa en silencio', async () => {
    const avisos = new AvisosEnMemoria();
    await avisos.encolar({
      cobroId: 'cobro-que-no-existe',
      consumidorId: 'novuchat',
      encoladoEn: T0,
      intentos: 0,
      proximoIntentoEn: T0,
      ultimoError: null,
      cerradoEn: null,
      desenlace: null,
    });
    const { depsAviso } = armar(new NotificadorEnMemoria(), avisos);
    const { lineas, registrar } = recolector();
    await pasoDeAvisos(depsAviso, AHORA, registrar);
    expect(lineas.some((l) => l.nivel === 'error' && l.texto.includes('cobro-que-no-existe'))).toBe(true);
  });

  it('si la cola no se puede leer, lo registra y no lanza', async () => {
    class ColaIlegible extends AvisosEnMemoria {
      override listarParaEnviar(): Promise<Resultado<never, ErrorPuerto>> {
        return Promise.resolve({
          ok: false,
          error: { tipo: 'INDISPONIBLE', mensaje: 'x', reintentable: true, codigoProveedor: null },
        });
      }
    }
    const { depsAviso } = armar(new NotificadorEnMemoria(), new ColaIlegible());
    const { lineas, registrar } = recolector();
    await expect(pasoDeAvisos(depsAviso, AHORA, registrar)).resolves.toBeUndefined();
    expect(lineas).toHaveLength(1);
    expect(lineas[0]?.nivel).toBe('error');
  });
});
