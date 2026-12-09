import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { esExito } from '@mqs/qr-core';
import { afterEach, describe, expect, it } from 'vitest';

import { transporteFetch } from './http.js';

const servidores: Server[] = [];

async function escuchar(servidor: Server): Promise<string> {
  servidores.push(servidor);
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
  return `http://127.0.0.1:${String((servidor.address() as AddressInfo).port)}`;
}

afterEach(() => {
  for (const s of servidores.splice(0)) s.close();
});

describe('transporte del BNB', () => {
  it('no sigue una redirección: el cuerpo del login no llega a otro servidor', async () => {
    let recibidas = 0;
    const ajeno = await escuchar(
      createServer((_, res) => {
        recibidas += 1;
        res.end('{}');
      }),
    );
    const banco = await escuchar(
      createServer((_, res) => {
        res.writeHead(307, { Location: ajeno }).end();
      }),
    );

    const r = await transporteFetch()({ metodo: 'POST', url: banco, cuerpo: { clave: 'de-mentira' } });

    expect(esExito(r)).toBe(false);
    expect(recibidas).toBe(0);
  });
});
