import { readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';

import { z } from 'zod';

/**
 * Cuántas entradas de `X-Forwarded-For`, desde la derecha, escribe la
 * infraestructura en la que se confía. Por verificar al desplegar.
 */
export const SALTOS_DE_CONFIANZA = 1;

export type FiltroDeIps = (ip: string) => boolean;

const NADIE: FiltroDeIps = () => false;

const esquemaLista = z.object({ ips: z.array(z.string()) });

export function ipDeOrigen(xForwardedFor: string | undefined): string | null {
  const entrada = xForwardedFor?.split(',').at(-SALTOS_DE_CONFIANZA)?.trim();
  return entrada !== undefined && isIP(entrada) !== 0 ? entrada : null;
}

const familia = (version: number): 'ipv4' | 'ipv6' => (version === 4 ? 'ipv4' : 'ipv6');

/** Devuelve `false` si la entrada no es una IP ni un CIDR utilizable. */
function agregar(lista: BlockList, entrada: string): boolean {
  const [direccion = '', prefijo, ...sobra] = entrada.split('/');
  const version = isIP(direccion);
  if (version === 0 || sobra.length > 0) {
    return false;
  }
  if (prefijo === undefined) {
    lista.addAddress(direccion, familia(version));
    return true;
  }
  const bits = /^\d{1,3}$/.test(prefijo) ? Number(prefijo) : 0;
  // `/0` abriría la puerta a todo internet: se trata como lista inválida.
  if (bits < 1 || bits > (version === 4 ? 32 : 128)) {
    return false;
  }
  lista.addSubnet(direccion, bits, familia(version));
  return true;
}

/** Una lista vacía o con cualquier entrada inválida no deja entrar a nadie. */
export function crearFiltroDeIps(config: unknown): FiltroDeIps {
  const leida = esquemaLista.safeParse(config);
  const lista = new BlockList();
  if (!leida.success || !leida.data.ips.every((entrada) => agregar(lista, entrada))) {
    return NADIE;
  }
  return (ip) => {
    const version = isIP(ip);
    return version !== 0 && lista.check(ip, familia(version));
  };
}

export function cargarFiltroDeIps(archivo: URL): FiltroDeIps {
  try {
    const config: unknown = JSON.parse(readFileSync(archivo, 'utf8'));
    return crearFiltroDeIps(config);
  } catch {
    return NADIE;
  }
}
