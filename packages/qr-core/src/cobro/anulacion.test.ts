import { describe, expect, it } from 'vitest';

import { esExito, exito, fallo, type Resultado } from '../comun/resultado.js';
import { anularEnProveedor, type Anulador } from './anulacion.js';
import { ORIGENES_QR, type OrigenQr } from './cobro.js';

const T0 = new Date('2026-12-01T10:00:00.000Z');

type ErrorDoble = { readonly tipo: 'RECHAZADO'; readonly mensaje: string };

/** Anulador de prueba que cuenta sus llamadas. */
function unAnulador(
  origen: OrigenQr,
  respuesta: Resultado<void, ErrorDoble> = exito(undefined),
): Anulador<ErrorDoble> & { readonly llamadas: string[] } {
  const llamadas: string[] = [];
  return {
    origen,
    llamadas,
    anular: (referencia) => {
      llamadas.push(referencia);
      return Promise.resolve(respuesta);
    },
  };
}

const PARES = ORIGENES_QR.flatMap((anulador) => ORIGENES_QR.map((qr) => [anulador, qr] as const));

describe('anularEnProveedor: la constancia declara su riel', () => {
  it.each(PARES)('anulador %s sobre un QR %s', async (origenAnulador, origenQr) => {
    const anulador = unAnulador(origenAnulador);
    const r = await anularEnProveedor(anulador, { referenciaProveedor: 'ref-1', origen: origenQr }, T0);

    if (origenAnulador === origenQr) {
      expect(esExito(r)).toBe(true);
      expect(esExito(r) && r.valor).toMatchObject({
        referenciaProveedor: 'ref-1',
        anuladoEn: T0,
        origen: origenQr,
      });
      expect(anulador.llamadas).toEqual(['ref-1']);
    } else {
      expect(r).toEqual({
        ok: false,
        error: { tipo: 'ANULACION_DE_OTRO_RIEL', origenQr, origenAnulacion: origenAnulador },
      });
      // Ni siquiera se llama al banco: el control va antes del efecto.
      expect(anulador.llamadas).toEqual([]);
    }
  });

  it('un fallo del proveedor se propaga sin constancia', async () => {
    const error: ErrorDoble = { tipo: 'RECHAZADO', mensaje: 'no' };
    const anulador = unAnulador('api-baneco', fallo(error));
    const r = await anularEnProveedor(
      anulador,
      { referenciaProveedor: 'ref-1', origen: 'api-baneco' },
      T0,
    );
    expect(r).toEqual({ ok: false, error });
    expect(anulador.llamadas).toEqual(['ref-1']);
  });
});
