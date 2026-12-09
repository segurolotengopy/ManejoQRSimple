/**
 * Observación de las llamadas al banco: método, ruta sin host ni query, estado
 * HTTP y demora. El cuerpo nunca sale de acá: el del inicio de sesión lleva la
 * credencial en claro.
 */

import { esExito } from '@mqs/qr-core';

import type { Transporte } from './http.js';

export type LlamadaAlBancoBnb = {
  readonly metodo: string;
  readonly ruta: string;
  readonly ms: number;
  readonly status: number | null;
  readonly falla: string | null;
};

export function transporteObservado(
  base: Transporte,
  observar: (llamada: LlamadaAlBancoBnb) => void,
  reloj: () => number = () => Date.now(),
): Transporte {
  return async (peticion) => {
    const inicio = reloj();
    const respuesta = await base(peticion);
    observar({
      metodo: peticion.metodo,
      ruta: new URL(peticion.url).pathname,
      ms: reloj() - inicio,
      status: esExito(respuesta) ? respuesta.valor.status : null,
      falla: esExito(respuesta) ? null : respuesta.error.tipo,
    });
    return respuesta;
  };
}
