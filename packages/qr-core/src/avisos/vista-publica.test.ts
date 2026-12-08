import { describe, expect, it } from 'vitest';

import { vistaPublicaDelPago } from './vista-publica.js';

describe('vistaPublicaDelPago', () => {
  it.each([
    ['watcher-baneco', 'api-baneco'],
    ['watcher-bnb', 'api-bnb'],
  ] as const)('publica el riel %s como %s', (riel, publico) => {
    const vista = vistaPublicaDelPago({
      confirmadoEn: new Date('2026-12-07T12:00:00Z'),
      ocurridoEn: null,
      montoCentavos: null,
      riel,
      confirmadoPor: 'sistema',
    });
    expect(vista['riel']).toBe(publico);
  });
});
