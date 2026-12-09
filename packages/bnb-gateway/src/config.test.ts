import { describe, expect, it } from 'vitest';

import { describirBnb, leerConfigBnb } from './config.js';
import { EL_AVISO_DE_PAGO_CONFIRMA } from './index.js';
import { configFalsa, ENTORNO_FALSO } from './pruebas/banco-falso.js';

describe('configuración del BNB', () => {
  it('no deja ver las credenciales', () => {
    const config = configFalsa();
    expect(JSON.stringify(config) + describirBnb(config)).not.toContain('de-mentira');
  });

  it.each([
    'http://test.banco.invalid',
    'https://usuario:clave@banco.invalid',
    'https://banco.invalid/?x=1',
    'no-es-url',
  ])('rechaza la URL %s', (url) => {
    expect(leerConfigBnb({ ...ENTORNO_FALSO, BNB_TEST_BASE_URL: url }).ok).toBe(false);
  });

  it('admite http solo en localhost y quita la barra final', () => {
    const r = leerConfigBnb({ ...ENTORNO_FALSO, BNB_TEST_BASE_URL: 'http://localhost:9999/' });
    expect(r.ok && r.valor.baseUrl).toBe('http://localhost:9999');
  });

  it('producción no tiene URL por defecto', () => {
    expect(leerConfigBnb({ BNB_ENV: 'prod' })).toEqual({
      ok: false,
      error: { tipo: 'FALTA_VARIABLE', variable: 'BNB_PROD_BASE_URL' },
    });
  });

  it('un marcador sin reemplazar no es un valor', () => {
    expect(leerConfigBnb({ ...ENTORNO_FALSO, BNB_TEST_AUTHORIZATION_ID: '<clave>' }).ok).toBe(false);
  });

  it('regla BNB-1: el aviso del banco nunca confirma', () => {
    expect(EL_AVISO_DE_PAGO_CONFIRMA).toBe(false);
  });
});
