import { describe, expect, it } from 'vitest';

import { rutaAutorizada } from './secreto-ruta.js';

const SECRETO = 's'.repeat(43);
const ruta = (secreto: string) => `/${secreto}/ReceiveNotification`;

describe('secreto en la ruta', () => {
  it('admite solo la ruta exacta', () => {
    expect(rutaAutorizada(ruta(SECRETO), SECRETO)).toBe(true);
  });

  it.each([
    ['otro secreto', ruta('t'.repeat(43))],
    ['prefijo del secreto', ruta(SECRETO.slice(1))],
    ['barra final', `${ruta(SECRETO)}/`],
    ['otras mayúsculas', `/${SECRETO}/receivenotification`],
    ['algo delante', `/bnbAviso${ruta(SECRETO)}`],
    ['sin secreto', '/ReceiveNotification'],
    ['raíz', '/'],
  ])('rechaza %s', (_caso, otra) => {
    expect(rutaAutorizada(otra, SECRETO)).toBe(false);
  });

  it.each([
    ['vacío', ''],
    ['corto', 's'.repeat(42)],
    ['largo', 's'.repeat(129)],
    ['con caracteres fuera del alfabeto', `${'s'.repeat(43)}.`],
    ['con salto de línea final', `${'s'.repeat(43)}\n`],
  ])('con un secreto configurado %s no entra nadie, ni acertando la ruta', (_caso, secreto) => {
    expect(rutaAutorizada(ruta(secreto), secreto)).toBe(false);
  });
});
