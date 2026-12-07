import { esExito } from '@mqs/qr-core';
import { describe, expect, it } from 'vitest';

import { transporteObservado, type LlamadaAlBancoBnb } from '../client/observacion.js';
import { armarBnb, BancoFalso, configFalsa } from '../pruebas/banco-falso.js';
import { ProveedorDeTokenBnb } from './token.js';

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

  it('una caída del banco sí se puede reintentar', async () => {
    const banco = new BancoFalso();
    banco.forzar('token', null, 503);
    const tokens = new ProveedorDeTokenBnb(configFalsa(), banco.transporte);
    expect(esExito(await tokens.obtener())).toBe(false);
    expect(esExito(await tokens.obtener())).toBe(true);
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
