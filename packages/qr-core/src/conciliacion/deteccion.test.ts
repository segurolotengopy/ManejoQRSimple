import { describe, expect, it } from 'vitest';

import { ORIGEN_QR_DEL_PROVEEDOR, PROVEEDORES } from '../cobro/cobro.js';
import {
  claveBnb,
  claveDelRiel,
  deteccionDelRiel,
  ORIGENES_DETECCION,
  rielCorresponde,
  type OrigenDeteccion,
} from './deteccion.js';

const CLAVES = ['baneco:q:t', 'bnb:51:3JAO702813', 'simulado:q', 'yape:abc'] as const;

const ACEPTA: Readonly<Record<OrigenDeteccion, readonly string[]>> = {
  'watcher-baneco': ['baneco:q:t'],
  'watcher-bnb': ['bnb:51:3JAO702813'],
  'scraper-yape': ['simulado:q', 'yape:abc'],
  'watcher-simulado': ['simulado:q', 'yape:abc'],
};

describe('claveDelRiel: cada banco tiene su espacio de claves', () => {
  it.each(ORIGENES_DETECCION.flatMap((r) => CLAVES.map((c) => [r, c] as const)))(
    '%s con %s',
    (riel, clave) => {
      expect(claveDelRiel(riel, clave)).toBe(ACEPTA[riel].includes(clave));
    },
  );

  it('claveBnb arma una clave del espacio del BNB', () => {
    expect(claveBnb('51', '3JAO702813')).toBe('bnb:51:3JAO702813');
  });
});

describe('el riel del BNB no se mezcla con los demás', () => {
  it('no paga un QR de Baneco ni simulado, ni al revés', () => {
    expect(rielCorresponde('watcher-bnb', 'api-baneco')).toBe(false);
    expect(rielCorresponde('watcher-bnb', 'simulado')).toBe(false);
    expect(rielCorresponde('watcher-baneco', 'api-bnb')).toBe(false);
    expect(rielCorresponde('watcher-simulado', 'api-bnb')).toBe(false);
    expect(rielCorresponde('watcher-bnb', 'api-bnb')).toBe(true);
  });

  it('un abono simulado con clave bnb: no cuenta', () => {
    expect(
      deteccionDelRiel({ origenDeteccion: 'watcher-simulado', idDeduplicacion: 'bnb:1:X' }, 'simulado'),
    ).toBe(false);
  });

  it('cada proveedor dice qué QR se le pide', () => {
    expect(Object.keys(ORIGEN_QR_DEL_PROVEEDOR).sort()).toEqual([...PROVEEDORES].sort());
    expect(ORIGEN_QR_DEL_PROVEEDOR.bnb).toBe('api-bnb');
    expect(ORIGEN_QR_DEL_PROVEEDOR.baneco).toBe('api-baneco');
  });
});
