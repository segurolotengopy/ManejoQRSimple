/**
 * El borde HTTP: salud sin autenticación y robustez ante pedidos que antes
 * podían tumbar el proceso (bloque 4C de docs/11).
 *
 * Se usa `node:http` y no `fetch` porque hay que mandar `//` literal como ruta.
 */

import { request, type IncomingHttpHeaders, type Server } from 'node:http';
import { connect } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import type { VerificadorDeToken } from './api/enrutador.js';
import type { ContextoApi } from './api/handlers.js';
import { RegistroEventos } from './registro.js';
import { crearServidor } from './servidor.js';

const ORIGEN = 'http://localhost:5173';
const AHORA = new Date('2027-01-01T12:00:00.000Z');

/** Con este token el verificador lanza; con cualquier otro, lo rechaza. */
const TOKEN_QUE_REVIENTA = 'token-que-hace-lanzar-al-verificador';

const verificador: VerificadorDeToken = (token) =>
  token === TOKEN_QUE_REVIENTA ? Promise.reject(new Error('secreto')) : Promise.resolve(null);

let abierto: Server | null = null;

afterEach(async () => {
  const servidor = abierto;
  abierto = null;
  if (servidor !== null) {
    servidor.closeAllConnections();
    await new Promise<void>((resolver) => servidor.close(() => { resolver(); }));
  }
});

async function levantar(): Promise<{ servidor: Server; puerto: number; registro: RegistroEventos }> {
  const registro = new RegistroEventos(() => AHORA);
  const servidor = crearServidor({
    // Ningún pedido de estas pruebas pasa de la autenticación: no hay handler que lo lea.
    ctx: {} as ContextoApi,
    verificador,
    origenPermitido: ORIGEN,
    registro,
  });
  await new Promise<void>((resolver) => servidor.listen(0, '127.0.0.1', resolver));
  abierto = servidor;
  const direccion = servidor.address();
  const puerto = typeof direccion === 'object' && direccion !== null ? direccion.port : 0;
  return { servidor, puerto, registro };
}

type Recibido = {
  readonly status: number | undefined;
  readonly cabeceras: IncomingHttpHeaders;
  readonly texto: string;
};

function pedir(puerto: number, ruta: string, metodo = 'GET', token: string | null = null): Promise<Recibido> {
  return new Promise((resolver, rechazar) => {
    const pedido = request(
      {
        host: '127.0.0.1',
        port: puerto,
        method: metodo,
        path: ruta,
        agent: false,
        headers: token === null ? {} : { Authorization: `Bearer ${token}` },
      },
      (res) => {
        const partes: Buffer[] = [];
        res.on('data', (trozo: Buffer) => partes.push(trozo));
        res.on('end', () => {
          resolver({ status: res.statusCode, cabeceras: res.headers, texto: Buffer.concat(partes).toString('utf8') });
        });
        res.on('error', rechazar);
      },
    );
    pedido.on('error', rechazar);
    pedido.end();
  });
}

describe('GET /salud', () => {
  it('responde 200 sin token, con el cuerpo exacto y sin registrar', async () => {
    const { puerto, registro } = await levantar();

    const respuesta = await pedir(puerto, '/salud');

    expect(respuesta.status).toBe(200);
    expect(respuesta.texto).toBe('{"ok":true}');
    expect(respuesta.cabeceras['content-type']).toBe('application/json; charset=utf-8');
    expect(respuesta.cabeceras['access-control-allow-origin']).toBe(ORIGEN);
    expect(registro.listar()).toHaveLength(0);
  });

  it('una ruta parecida exige token', async () => {
    const { puerto } = await levantar();

    expect((await pedir(puerto, '/salud/x')).status).toBe(401);
  });

  it('con otro método exige token', async () => {
    const { puerto } = await levantar();

    expect((await pedir(puerto, '/salud', 'POST')).status).toBe(401);
  });
});

describe('robustez del servidor', () => {
  it('una ruta que no se puede interpretar da 400 y el proceso sigue atendiendo', async () => {
    const { puerto, registro } = await levantar();

    const respuesta = await pedir(puerto, '//');

    expect(respuesta.status).toBe(400);
    expect(JSON.parse(respuesta.texto)).toEqual({
      error: { codigo: 'RUTA_INVALIDA', mensaje: 'La ruta no es válida.' },
    });
    expect(registro.listar()).toHaveLength(0);
    expect((await pedir(puerto, '/salud')).status).toBe(200);
  });

  it('una excepción no prevista da 500 sin filtrar el mensaje, y sigue atendiendo', async () => {
    const { puerto, registro } = await levantar();

    const respuesta = await pedir(puerto, '/api/cobros', 'GET', TOKEN_QUE_REVIENTA);

    expect(respuesta.status).toBe(500);
    expect(JSON.parse(respuesta.texto)).toEqual({
      error: { codigo: 'ERROR_INTERNO', mensaje: 'Error interno.' },
    });
    expect(respuesta.cabeceras['content-type']).toBe('application/json; charset=utf-8');
    expect(respuesta.cabeceras['access-control-allow-origin']).toBe(ORIGEN);
    expect(respuesta.texto).not.toContain('secreto');

    const lineas = registro.listar();
    expect(lineas).toHaveLength(1);
    expect(lineas[0]?.nivel).toBe('error');
    expect(lineas[0]?.texto).toContain('Error');
    expect(lineas[0]?.texto).not.toContain('secreto');
    expect(lineas[0]?.texto).not.toContain('/api/cobros');

    expect((await pedir(puerto, '/salud')).status).toBe(200);
  });

  it('un cuerpo cortado a la mitad no tumba el servidor ni deja registro', async () => {
    const { servidor, puerto, registro } = await levantar();
    const cortado = new Promise<void>((resolver) => {
      servidor.once('request', (req) => {
        req.socket.once('close', () => { resolver(); });
        cliente.destroy();
      });
    });
    const cliente = connect(puerto, '127.0.0.1', () => {
      cliente.write('POST /api/cobros HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\n{"monto":');
    });

    await cortado;

    expect((await pedir(puerto, '/salud')).status).toBe(200);
    expect(registro.listar()).toHaveLength(0);
  });
});
