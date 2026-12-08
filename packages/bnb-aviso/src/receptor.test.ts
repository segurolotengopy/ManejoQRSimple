import { describe, expect, it, vi } from 'vitest';

import { crearFiltroDeIps } from './ips.js';
import { crearReceptor, LIMITE_BYTES } from './receptor.js';
import type { AvisoGuardado, EventoDeRegistro, Peticion } from './tipos.js';

const SECRETO = 's'.repeat(43);
const RUTA = `/${SECRETO}/ReceiveNotification`;
const IP = '203.0.113.5';
const AHORA = new Date('2026-12-07T12:00:00.000Z');
const NOMBRE = 'PAGADOR DE PRUEBA';
const VOUCHER = '1J9F121212';

const cuerpo = {
  QRId: '123',
  Gloss: 'glosa-de-prueba',
  VoucherId: VOUCHER,
  TransactionDateTime: '19/10/2020 17:30:15',
  originName: NOMBRE,
};

const peticion = (cambios: Partial<Peticion> = {}): Peticion => ({
  metodo: 'POST',
  ruta: RUTA,
  contentType: 'application/json',
  xForwardedFor: IP,
  rawBody: Buffer.from(JSON.stringify(cuerpo)),
  ...cambios,
});

function armar(opciones: { ips?: string[]; secreto?: string; falla?: boolean } = {}) {
  const documentos = new Map<string, AvisoGuardado>();
  const eventos: EventoDeRegistro[] = [];
  let instante = AHORA.getTime();
  const guardar = vi.fn((aviso: AvisoGuardado) => {
    if (opciones.falla === true) {
      return Promise.reject(new Error(`fallo en avisosBnb/${aviso.qrId}_${aviso.voucherId} ${NOMBRE}`));
    }
    const id = `${aviso.qrId}_${aviso.voucherId}`;
    if (documentos.has(id)) {
      return Promise.resolve('repetido' as const);
    }
    documentos.set(id, aviso);
    return Promise.resolve('nuevo' as const);
  });
  const obtenerSecreto = vi.fn(() => opciones.secreto ?? SECRETO);
  const recibir = crearReceptor({
    almacen: { guardar },
    ipPermitida: crearFiltroDeIps({ ips: opciones.ips ?? [IP] }),
    obtenerSecreto,
    ahora: () => new Date(instante++),
    registrar: (evento) => eventos.push(evento),
  });
  return { recibir, guardar, obtenerSecreto, documentos, eventos };
}

const OK = { status: 200, cuerpo: { success: true, message: 'OK' } };
const NO_ENCONTRADO = { status: 404 };

const rechazos: [string, string, Partial<Peticion>][] = [
  ['GET', 'metodo', { metodo: 'GET' }],
  ['OPTIONS', 'metodo', { metodo: 'OPTIONS' }],
  ['IP ajena', 'ip', { xForwardedFor: '198.51.100.9' }],
  ['IP del banco puesta a la izquierda', 'ip', { xForwardedFor: `${IP}, 198.51.100.9` }],
  ['sin X-Forwarded-For', 'ip', { xForwardedFor: undefined }],
  ['ruta ajena', 'ruta', { ruta: '/ReceiveNotification' }],
  ['sin Content-Type', 'content-type', { contentType: undefined }],
  ['texto plano', 'content-type', { contentType: 'text/plain' }],
  ['tipo parecido', 'content-type', { contentType: 'application/jsonp' }],
  ['otro parámetro', 'content-type', { contentType: 'application/json; otro=1' }],
  ['sin cuerpo crudo', 'tamano', { rawBody: undefined }],
  ['cuerpo grande', 'tamano', { rawBody: Buffer.alloc(LIMITE_BYTES + 1, ' ') }],
  ['JSON roto', 'json', { rawBody: Buffer.from(`{"originName":"${NOMBRE}",`) }],
  ['cuerpo vacío', 'json', { rawBody: Buffer.alloc(0) }],
  ['esquema inválido', 'esquema', { rawBody: Buffer.from(JSON.stringify({ ...cuerpo, VoucherId: '0' })) }],
];

describe('receptor del aviso', () => {
  it('guarda un aviso válido con exactamente cinco campos', async () => {
    const { recibir, documentos, eventos } = armar();
    await expect(recibir(peticion())).resolves.toStrictEqual(OK);
    expect([...documentos]).toStrictEqual([
      [
        `123_${VOUCHER}`,
        {
          qrId: '123',
          voucherId: VOUCHER,
          transactionDateTime: '19/10/2020 17:30:15',
          originName: NOMBRE,
          recibidoEn: AHORA,
        },
      ],
    ]);
    expect(eventos).toStrictEqual([{ resultado: 'aceptado', qrId: '123' }]);
  });

  it('un repetido responde igual y deja el primer recibidoEn', async () => {
    const { recibir, documentos, eventos } = armar();
    await recibir(peticion());
    await expect(recibir(peticion())).resolves.toStrictEqual(OK);
    expect(documentos.size).toBe(1);
    expect(documentos.get(`123_${VOUCHER}`)?.recibidoEn).toStrictEqual(AHORA);
    expect(eventos[1]).toStrictEqual({ resultado: 'repetido', qrId: '123' });
  });

  it.each(['application/json; charset=utf-8', 'Application/JSON;charset=UTF-8'])(
    'admite %s',
    async (contentType) => {
      await expect(armar().recibir(peticion({ contentType }))).resolves.toStrictEqual(OK);
    },
  );

  it('admite un cuerpo de exactamente el tamaño límite', async () => {
    const texto = JSON.stringify(cuerpo).padEnd(LIMITE_BYTES, ' ');
    await expect(armar().recibir(peticion({ rawBody: Buffer.from(texto) }))).resolves.toStrictEqual(OK);
  });

  it.each(rechazos)('%s: 404 sin cuerpo y sin tocar el almacén', async (_caso, motivo, cambios) => {
    const { recibir, guardar, eventos } = armar();
    const p = peticion(cambios);
    await expect(recibir(p)).resolves.toStrictEqual(NO_ENCONTRADO);
    expect(guardar).not.toHaveBeenCalled();
    expect(eventos).toHaveLength(1);
    expect(eventos[0]).toMatchObject({ resultado: 'rechazado', motivo });
    expect(Object.keys(eventos[0] ?? {})).toStrictEqual(['resultado', 'motivo', 'ipOrigen']);
  });

  it('con la IP rechazada ni siquiera se lee el secreto', async () => {
    const { recibir, obtenerSecreto, eventos } = armar();
    await recibir(peticion({ xForwardedFor: '198.51.100.9' }));
    expect(obtenerSecreto).not.toHaveBeenCalled();
    expect(eventos[0]).toStrictEqual({ resultado: 'rechazado', motivo: 'ip', ipOrigen: '198.51.100.9' });
  });

  it('con la lista de IP vacía no entra nadie', async () => {
    const { recibir, guardar } = armar({ ips: [] });
    await expect(recibir(peticion())).resolves.toStrictEqual(NO_ENCONTRADO);
    expect(guardar).not.toHaveBeenCalled();
  });

  it('sin secreto no entra nadie', async () => {
    const { recibir, guardar } = armar({ secreto: '' });
    await expect(recibir(peticion())).resolves.toStrictEqual(NO_ENCONTRADO);
    await expect(recibir(peticion({ ruta: '//ReceiveNotification' }))).resolves.toStrictEqual(NO_ENCONTRADO);
    expect(guardar).not.toHaveBeenCalled();
  });

  it('si el almacén falla responde 503 para que el banco pueda reintentar', async () => {
    const { recibir, eventos } = armar({ falla: true });
    await expect(recibir(peticion())).resolves.toStrictEqual({
      status: 503,
      cuerpo: { success: false, message: 'Error temporal' },
    });
    expect(eventos).toStrictEqual([{ resultado: 'error-almacen' }]);
  });

  it('ningún registro lleva el nombre, el VoucherId, el cuerpo ni la ruta', async () => {
    const todos: EventoDeRegistro[] = [];
    const sano = armar();
    await sano.recibir(peticion());
    await sano.recibir(peticion());
    for (const [, , cambios] of rechazos) {
      await sano.recibir(peticion(cambios));
    }
    await sano.recibir(peticion({ xForwardedFor: `${NOMBRE} ${RUTA}` }));
    const roto = armar({ falla: true });
    await roto.recibir(peticion());
    todos.push(...sano.eventos, ...roto.eventos);

    const registrado = JSON.stringify(todos);
    for (const prohibido of [NOMBRE, VOUCHER, SECRETO, 'ReceiveNotification', 'glosa-de-prueba']) {
      expect(registrado).not.toContain(prohibido);
    }
  });
});
