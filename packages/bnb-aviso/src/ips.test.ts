import { describe, expect, it } from 'vitest';

import { cargarFiltroDeIps, crearFiltroDeIps, ipDeOrigen, SALTOS_DE_CONFIANZA } from './ips.js';

describe('ipDeOrigen', () => {
  it('toma la entrada de más a la derecha: las de la izquierda las escribe el cliente', () => {
    expect(SALTOS_DE_CONFIANZA).toBe(1);
    expect(ipDeOrigen('203.0.113.1, 198.51.100.7')).toBe('198.51.100.7');
    expect(ipDeOrigen('203.0.113.1')).toBe('203.0.113.1');
    expect(ipDeOrigen('2001:db8::1')).toBe('2001:db8::1');
  });

  it.each([undefined, '', 'no-es-ip', '203.0.113.1, basura', '203.0.113.1,'])(
    'sin IP válida a la derecha devuelve null (%j)',
    (cabecera) => {
      expect(ipDeOrigen(cabecera)).toBeNull();
    },
  );
});

describe('lista de IP del BNB', () => {
  it('admite IP sueltas y rangos CIDR, v4 y v6', () => {
    const permite = crearFiltroDeIps({ ips: ['203.0.113.5', '198.51.100.0/24', '2001:db8::/32'] });
    expect(permite('203.0.113.5')).toBe(true);
    expect(permite('203.0.113.6')).toBe(false);
    expect(permite('198.51.100.200')).toBe(true);
    expect(permite('2001:db8::9')).toBe(true);
    expect(permite('2001:db9::1')).toBe(false);
  });

  it.each([
    ['vacía', { ips: [] }],
    ['sin el campo', {}],
    ['no es un objeto', ['203.0.113.5']],
    ['con una entrada inválida', { ips: ['203.0.113.5', 'banco'] }],
    ['con un prefijo imposible', { ips: ['203.0.113.5', '198.51.100.0/33'] }],
    ['con un prefijo vacío', { ips: ['203.0.113.5', '198.51.100.0/'] }],
    ['con un rango que abre todo', { ips: ['203.0.113.5', '0.0.0.0/0'] }],
  ])('%s: no entra nadie', (_caso, config) => {
    expect(crearFiltroDeIps(config)('203.0.113.5')).toBe(false);
  });

  it('el archivo versionado está vacío: hoy no entra nadie', () => {
    const permite = cargarFiltroDeIps(new URL('../config/ips-bnb.json', import.meta.url));
    expect(permite('203.0.113.5')).toBe(false);
  });

  it('un archivo ausente o que no es JSON no deja entrar a nadie', () => {
    expect(cargarFiltroDeIps(new URL('./no-existe.json', import.meta.url))('203.0.113.5')).toBe(false);
    expect(cargarFiltroDeIps(new URL(import.meta.url))('203.0.113.5')).toBe(false);
  });
});
