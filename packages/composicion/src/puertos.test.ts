import { CupoFirestore } from '@mqs/firestore-store';
import { CupoEnMemoria, esExito, type Centavos } from '@mqs/qr-core';
import { describe, expect, it } from 'vitest';

import { MensajeriaNoConfigurada } from './mensajeria.js';
import { construirPuertos, describirError, type OpcionesComposicion } from './puertos.js';

const LLAVE = '0123456789abcdef0123456789abcdef';

const ENTORNO_BANECO = {
  BANECO_ENV: 'cert',
  BANECO_CERT_BASE_URL: 'https://apimktdesa.baneco.com.bo/ApiGateway',
  BANECO_CERT_USERNAME: 'usuario',
  BANECO_CERT_PASSWORD: 'password',
  BANECO_CERT_AES_KEY: LLAVE,
  BANECO_CERT_ACCOUNT_CREDIT: '1234567890',
} as const;

function armar(env: Record<string, string | undefined>, db: OpcionesComposicion['db'] = null) {
  return construirPuertos({ env, db, mensajeria: new MensajeriaNoConfigurada() });
}

describe('el cupo por consumidor', () => {
  it('sin db, los cupos son en memoria', () => {
    const r = armar({});
    expect(esExito(r) && r.valor.cupos instanceof CupoEnMemoria).toBe(true);
  });
});

describe('selección por variable de entorno', () => {
  it('sin variables, todo es mock: el default no toca el banco', () => {
    const r = armar({});
    expect(esExito(r)).toBe(true);
    if (esExito(r)) {
      // La mensajería NO cae en mock por defecto: fingir que el mensaje salió
      // sería peor que fallar. Solo el demo la pide explícitamente.
      expect(r.valor.resumen).toBe(
        'qr=mock watcher=mock mensajeria=no-configurada persistencia=memoria avisos=sin-destinos',
      );
    }
  });

  it('arma los adaptadores de Baneco cuando se los pide', () => {
    const r = armar({ ...ENTORNO_BANECO, QR_PROVIDER: 'baneco', PAYMENT_WATCHER: 'baneco' });
    expect(esExito(r)).toBe(true);
    if (esExito(r)) {
      expect(r.valor.resumen).toContain('qr=baneco watcher=baneco');
    }
  });

  it.each(['mock', 'simulado'])('QR_PROVIDER=%s declara el riel simulado', (modo) => {
    const r = armar({ QR_PROVIDER: modo });
    expect(esExito(r) && r.valor.deps.qr.origen).toBe('simulado');
  });

  it('QR_PROVIDER=baneco declara el riel api-baneco', () => {
    const r = armar({ ...ENTORNO_BANECO, QR_PROVIDER: 'baneco', PAYMENT_WATCHER: 'baneco' });
    expect(esExito(r) && r.valor.deps.qr.origen).toBe('api-baneco');
  });

  it('permite combinar: QR de mock, watcher del banco', () => {
    // Útil para probar la detección real sin emitir QRs de verdad.
    const r = armar({ ...ENTORNO_BANECO, QR_PROVIDER: 'mock', PAYMENT_WATCHER: 'baneco' });
    expect(esExito(r) && r.valor.resumen).toContain('qr=mock watcher=baneco');
  });

  it('no exige configuración de Baneco si ningún puerto la necesita', () => {
    expect(esExito(armar({ QR_PROVIDER: 'mock', PAYMENT_WATCHER: 'mock' }))).toBe(true);
  });

  it('falla si se pide Baneco sin su configuración', () => {
    const r = armar({ QR_PROVIDER: 'baneco', PAYMENT_WATCHER: 'mock' });
    expect(esExito(r)).toBe(false);
    if (!esExito(r)) {
      expect(r.error.tipo).toBe('CONFIG_BANECO');
    }
  });

  it.each(['QR_PROVIDER', 'PAYMENT_WATCHER'])('rechaza un modo inválido en %s', (variable) => {
    const r = armar({ [variable]: 'inventado' });
    expect(esExito(r)).toBe(false);
    if (!esExito(r)) {
      // El error lleva el nombre de la variable, nunca el valor leído del
      // entorno: si no lo transporta, no hay nada que se pueda filtrar.
      expect(r.error).toEqual({ tipo: 'MODO_INVALIDO', variable });
    }
  });

  it.each(['QR_PROVIDER', 'PAYMENT_WATCHER'])('rechaza yape en %s: está diferido (D1)', (variable) => {
    // Arrancar con un adaptador esqueleto sería peor que no arrancar.
    const r = armar({ [variable]: 'yape' });
    expect(esExito(r)).toBe(false);
    if (!esExito(r)) {
      expect(r.error.tipo).toBe('MODO_NO_IMPLEMENTADO');
    }
  });
});

describe('mensajería', () => {
  it('con MESSAGING_PROVIDER=mock usa el proveedor en memoria', () => {
    const r = armar({ MESSAGING_PROVIDER: 'mock' });
    expect(esExito(r) && r.valor.resumen).toContain('mensajeria=mock');
  });

  it('cualquier otro valor deja el proveedor inyectado, que falla a propósito', async () => {
    const r = armar({ MESSAGING_PROVIDER: 'wa-bridge' });
    expect(esExito(r) && r.valor.resumen).toContain('mensajeria=no-configurada');
    if (!esExito(r)) return;

    const envio = await r.valor.deps.mensajeria.enviarConfirmacion({ id: 'c1' } as never);
    expect(esExito(envio)).toBe(false);
  });
});

describe('persistencia', () => {
  it('sin db, usa memoria — y no hay variable de entorno que cambie eso', () => {
    // Es deliberado: ningún .env mal copiado puede hacer que un test escriba
    // en el proyecto real.
    const r = armar({});
    expect(esExito(r) && r.valor.resumen).toContain('persistencia=memoria');
  });

  it('con db, usa Firestore', () => {
    // Alcanza con un objeto que cumpla la forma: acá solo se prueba la elección.
    const dbFalsa = { collection: () => ({}) } as unknown as OpcionesComposicion['db'];
    const r = armar({}, dbFalsa);
    expect(esExito(r) && r.valor.resumen).toContain('persistencia=firestore');
    // El cupo tiene que ser el compartido: uno en memoria se reinicia con la API.
    expect(esExito(r) && r.valor.cupos instanceof CupoFirestore).toBe(true);
  });
});

describe('describirError()', () => {
  it('explica cada falla sin filtrar secretos', () => {
    const invalido = describirError({ tipo: 'MODO_INVALIDO', variable: 'QR_PROVIDER' });
    expect(invalido).toContain('QR_PROVIDER');
    expect(invalido).toContain('mock');
    expect(
      describirError({ tipo: 'MODO_NO_IMPLEMENTADO', variable: 'PAYMENT_WATCHER', modo: 'yape' }),
    ).toContain('todavía no está implementado');

    const texto = describirError({ tipo: 'CONFIG_BANECO', detalle: 'FALTA_VARIABLE' });
    expect(texto).toContain('BANECO_');
    expect(texto).not.toContain(LLAVE);
  });
});

describe('MensajeriaNoConfigurada', () => {
  it('falla en vez de fingir éxito, y dice por qué', async () => {
    const m = new MensajeriaNoConfigurada();
    const r = await m.enviarConfirmacion({ id: 'c1' } as never);
    expect(esExito(r)).toBe(false);
    if (!esExito(r)) {
      expect(r.error.mensaje).toContain('wa-bridge');
      expect(r.error.reintentable).toBe(true);
    }
  });

  it('drenar() devuelve lo pendiente y lo vacía', async () => {
    const m = new MensajeriaNoConfigurada();
    await m.enviarConfirmacion({ id: 'c1' } as never);
    await m.enviarConfirmacion({ id: 'c2' } as never);

    expect(m.drenar()).toEqual(['confirmación del cobro c1', 'confirmación del cobro c2']);
    expect(m.drenar()).toEqual([]);
  });
});

describe('el QR de los modos mock y simulado se declara simulado', () => {
  it.each(['mock', 'simulado'])('con QR_PROVIDER=%s, el QR emitido es de origen simulado', async (modo) => {
    // El dominio no deja que una detección simulada confirme un QR que no sea
    // simulado: por eso el proveedor falso tiene que decir que lo es.
    const r = armar({ QR_PROVIDER: modo, PAYMENT_WATCHER: 'mock' });
    expect(esExito(r)).toBe(true);
    if (!esExito(r)) return;
    const emitido = await r.valor.deps.qr.emitir({
      cobroId: 'cobro-1',
      montoCentavos: 1_000 as Centavos,
      venceEn: new Date(Date.now() + 3_600_000),
      concepto: 'Prueba',
      qrVersion: 1,
      origenEsperado: 'api-baneco',
    });
    expect(esExito(emitido) && emitido.valor.origen).toBe('simulado');
  });
});

describe('alNoEncolarAviso', () => {
  it('se pasa a las dependencias, y sin él no hay gancho', () => {
    const gancho = () => undefined;
    const con = construirPuertos({
      env: {},
      db: null,
      mensajeria: new MensajeriaNoConfigurada(),
      alNoEncolarAviso: gancho,
    });
    const sin = armar({});
    expect(esExito(con) && con.valor.deps.alNoEncolarAviso).toBe(gancho);
    expect(esExito(sin) && sin.valor.deps.alNoEncolarAviso).toBeUndefined();
  });
});
