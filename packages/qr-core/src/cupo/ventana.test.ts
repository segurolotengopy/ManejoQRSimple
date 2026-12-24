import { describe, expect, it } from 'vitest';

import { aplicarCupo } from './ventana.js';

const HORA = 3_600_000;

describe('aplicarCupo', () => {
  it('admite exactamente el máximo y rechaza el siguiente', () => {
    let marcas: readonly number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const d = aplicarCupo(marcas, 1_000 + i, HORA, 3);
      expect(d.dentro).toBe(true);
      marcas = d.marcas;
    }
    expect(marcas).toHaveLength(3);
    const cuarto = aplicarCupo(marcas, 1_010, HORA, 3);
    expect(cuarto.dentro).toBe(false);
    expect(cuarto.marcas).toEqual(marcas);
  });

  it('una marca justo en el límite sale de la ventana y un milisegundo después cuenta', () => {
    const marcas = [1_000];
    // 1 ms antes de cumplirse la hora: la marca todavía cuenta.
    expect(aplicarCupo(marcas, 1_000 + HORA - 1, HORA, 1).dentro).toBe(false);
    // Justo a una hora: ya salió.
    const salio = aplicarCupo(marcas, 1_000 + HORA, HORA, 1);
    expect(salio.dentro).toBe(true);
    expect(salio.marcas).toEqual([1_000 + HORA]);
  });

  it('con un máximo menor que las marcas guardadas, rechaza y no las anota', () => {
    const marcas = [10, 20, 30, 40];
    const d = aplicarCupo(marcas, 50, HORA, 2);
    expect(d.dentro).toBe(false);
    expect(d.marcas).toEqual(marcas);
  });

  it('un rechazado no extiende el castigo', () => {
    const marcas = [1_000, 2_000];
    const rechazado = aplicarCupo(marcas, 3_000, HORA, 2);
    expect(rechazado.dentro).toBe(false);
    expect(rechazado.marcas).toEqual([1_000, 2_000]);
    // Al vencer la primera marca, vuelve a entrar.
    expect(aplicarCupo(rechazado.marcas, 1_000 + HORA + 1, HORA, 2).dentro).toBe(true);
  });

  it('los valores no finitos niegan y conservan las marcas', () => {
    const marcas = [1_000];
    for (const [ahora, ventana, maximo] of [
      [Number.NaN, HORA, 5],
      [1_000, Number.POSITIVE_INFINITY, 5],
      [1_000, HORA, Number.NaN],
      [1_000, HORA, Number.POSITIVE_INFINITY],
    ] as const) {
      const d = aplicarCupo(marcas, ahora, ventana, maximo);
      expect(d.dentro).toBe(false);
      expect(d.marcas).toEqual(marcas);
    }
  });

  it('no muta las marcas recibidas', () => {
    const marcas = Object.freeze([1_000]);
    expect(() => aplicarCupo(marcas, 2_000, HORA, 5)).not.toThrow();
  });
});
