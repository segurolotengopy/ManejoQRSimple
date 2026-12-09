import { esExito, fallo } from '@mqs/qr-core';
import { describe, expect, it } from 'vitest';

import { errorPuerto } from '../client/http.js';
import { transporteObservado, type LlamadaAlBancoBnb } from '../client/observacion.js';
import { armarBnb, BancoFalso, configFalsa } from '../pruebas/banco-falso.js';
import { MAX_INTENTOS_SIN_TOKEN, ProveedorDeTokenBnb } from './token.js';

const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.y`;

describe('token del BNB', () => {
  it('manda accountId y authorizationId y reutiliza el token', async () => {
    const banco = new BancoFalso();
    const tokens = new ProveedorDeTokenBnb(configFalsa(), banco.transporte);
    await Promise.all([tokens.obtener(), tokens.obtener()]);
    await tokens.obtener();
    expect(banco.llamadas('token').map((p) => p.cuerpo)).toEqual([
      { accountId: 'cuenta-de-mentira', authorizationId: 'clave-de-mentira' },
    ]);
  });

  it('renueva 60 s antes del exp', async () => {
    const banco = new BancoFalso();
    let ahora = 0;
    banco.forzar('token', { success: true, message: jwt(600) });
    const tokens = new ProveedorDeTokenBnb(configFalsa(), banco.transporte, () => new Date(ahora));
    await tokens.obtener();
    ahora = 539_000;
    await tokens.obtener();
    ahora = 541_000;
    await tokens.obtener();
    expect(banco.llamadas('token')).toHaveLength(2);
  });

  it.each([
    [200, { success: false, message: 'usuario tal' }],
    [401, null],
    [400, null],
  ])('un rechazo (HTTP %i) no se reintenta', async (status, cuerpo) => {
    const banco = new BancoFalso();
    banco.forzar('token', cuerpo, status);
    const tokens = new ProveedorDeTokenBnb(configFalsa(), banco.transporte);
    expect(esExito(await tokens.obtener())).toBe(false);
    expect(esExito(await tokens.obtener())).toBe(false);
    expect(banco.llamadas('token')).toHaveLength(1);
  });

  it.each([
    [503, null],
    [500, null],
    [408, null],
    [429, null],
    [200, { inesperado: true }],
  ])('sin token (HTTP %i) espera cada vez más y luego reintenta', async (status, cuerpo) => {
    const banco = new BancoFalso();
    let ahora = 0;
    banco.forzar('token', cuerpo, status);
    banco.forzar('token', cuerpo, status);
    const tokens = new ProveedorDeTokenBnb(configFalsa(), banco.transporte, () => new Date(ahora));
    expect(esExito(await tokens.obtener())).toBe(false);
    ahora = 29_000;
    expect(esExito(await tokens.obtener())).toBe(false);
    expect(banco.llamadas('token')).toHaveLength(1);
    ahora = 30_000;
    expect(esExito(await tokens.obtener())).toBe(false);
    ahora = 89_000;
    await tokens.obtener();
    expect(banco.llamadas('token')).toHaveLength(2);
    ahora = 90_000;
    expect(esExito(await tokens.obtener())).toBe(true);
  });

  it('tras cinco intentos sin token no vuelve a llamar', async () => {
    const banco = new BancoFalso();
    let ahora = 0;
    const tokens = new ProveedorDeTokenBnb(configFalsa(), banco.transporte, () => new Date(ahora));
    for (let i = 0; i < 8; i += 1) {
      banco.forzar('token', null, 500);
      await tokens.obtener();
      ahora += 3_600_000;
    }
    expect(banco.llamadas('token')).toHaveLength(MAX_INTENTOS_SIN_TOKEN);
  });

  it('la red caída espera, pero no agota el tope', async () => {
    let ahora = 0;
    let llamadas = 0;
    const tokens = new ProveedorDeTokenBnb(
      configFalsa(),
      () => {
        llamadas += 1;
        return Promise.resolve(fallo(errorPuerto('INDISPONIBLE', 'sin red', true)));
      },
      () => new Date(ahora),
    );
    for (let i = 0; i < 8; i += 1) {
      await tokens.obtener();
      ahora += 3_600_000;
    }
    expect(llamadas).toBe(8);
  });

  it('si el token nuevo también recibe 401, no vuelve a iniciar sesión', async () => {
    const { cliente, banco } = armarBnb();
    banco.forzar('getQRStatusAsync', null, 401);
    banco.forzar('getQRStatusAsync', null, 401);
    expect(esExito(await cliente.estadoQr('51'))).toBe(false);
    expect(esExito(await cliente.estadoQr('51'))).toBe(false);
    expect(banco.llamadas('token')).toHaveLength(2);
    expect(banco.llamadas('getQRStatusAsync')).toHaveLength(2);
  });

  it('dos 401 simultáneos comparten una sola renovación', async () => {
    const { cliente, banco } = armarBnb();
    banco.estados.set(51, { statusId: 1, voucherId: null });
    banco.forzar('getQRStatusAsync', null, 401);
    banco.forzar('getQRStatusAsync', null, 401);
    const [a, b] = await Promise.all([cliente.estadoQr('51'), cliente.estadoQr('51')]);
    expect(esExito(a) && esExito(b)).toBe(true);
    expect(banco.llamadas('token')).toHaveLength(2);
  });

  it('ante un 401 en una operación renueva una sola vez', async () => {
    const { cliente, banco } = armarBnb();
    banco.estados.set(51, { statusId: 1, voucherId: null });
    banco.forzar('getQRStatusAsync', null, 401);
    expect(esExito(await cliente.estadoQr('51'))).toBe(true);
    expect(banco.llamadas('token')).toHaveLength(2);
  });

  it('la observación no incluye el cuerpo', async () => {
    const banco = new BancoFalso();
    const vistas: LlamadaAlBancoBnb[] = [];
    const tokens = new ProveedorDeTokenBnb(
      configFalsa(),
      transporteObservado(banco.transporte, (l) => vistas.push(l)),
    );
    await tokens.obtener();
    expect(vistas[0]?.ruta).toBe('/ClientAuthentication.API/api/v1/auth/token');
    expect(JSON.stringify(vistas)).not.toContain('de-mentira');
  });
});
