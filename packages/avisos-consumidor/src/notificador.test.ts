import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { esExito, type AvisoDeConfirmacion, type Centavos } from '@mqs/qr-core';
import { describe, expect, it } from 'vitest';

import type { Destino } from './destinos.js';
import { CABECERA_FIRMA, verificarFirma } from './firma.js';
import { NotificadorHttp, cuerpoDelAviso, type Transporte } from './notificador.js';

const AHORA = new Date('2026-09-20T12:00:00.000Z');
const SECRETO = 'secreto-de-mentira-de-32-caracter';

const DESTINO: Destino = {
  consumidorId: 'novuchat',
  url: 'https://novuchat.example/avisos',
  secreto: SECRETO,
};

function unAviso(sobrescribir: Partial<AvisoDeConfirmacion> = {}): AvisoDeConfirmacion {
  return {
    evento: 'cobro.confirmado',
    idEvento: 'cons-abc',
    consumidorId: 'novuchat',
    cobroId: 'cons-abc',
    referenciaExterna: 'plan-2026-09',
    montoCentavos: 15_050 as Centavos,
    pago: {
      confirmadoEn: AHORA,
      ocurridoEn: new Date(AHORA.getTime() - 10_000),
      montoCentavos: 15_050 as Centavos,
      riel: 'watcher-baneco',
      confirmadoPor: 'sistema',
    },
    ...sobrescribir,
  };
}

/** Transporte que anota lo que le pidieron y devuelve el estado que se le diga. */
function transporteQueResponde(status: number) {
  const pedidos: { url: string; headers: Record<string, string>; body: string }[] = [];
  const transporte: Transporte = (url, opciones) => {
    pedidos.push({ url, headers: { ...opciones.headers }, body: opciones.body });
    return Promise.resolve({ status, descartarCuerpo: () => Promise.resolve() });
  };
  return { transporte, pedidos };
}

describe('cuerpoDelAviso()', () => {
  it('lleva lo mínimo del cobro y nada del banco ni del pagador', () => {
    const cuerpo = JSON.parse(cuerpoDelAviso(unAviso())) as Record<string, unknown>;
    expect(cuerpo).toEqual({
      evento: 'cobro.confirmado',
      idEvento: 'cons-abc',
      cobro: {
        id: 'cons-abc',
        referenciaExterna: 'plan-2026-09',
        estado: 'CONFIRMADO',
        monto: '150.50',
        moneda: 'BOB',
        // La misma forma que `estadoCobro`: el pago va en `cobro.pago`.
        pago: {
          confirmadoEn: AHORA.toISOString(),
          ocurridoEn: new Date(AHORA.getTime() - 10_000).toISOString(),
          monto: '150.50',
          riel: 'api-baneco',
          confirmadoPor: 'automatico',
        },
      },
    });
  });

  it('`cobro.monto` es lo que pedía el cobro y `cobro.pago.monto` lo que entró, como en estadoCobro', () => {
    // Abono por menos aceptado a mano: pedía 123,45 y entraron 100,00.
    const aviso = unAviso({
      montoCentavos: 12_345 as Centavos,
      pago: { ...unAviso().pago, montoCentavos: 10_000 as Centavos, confirmadoPor: 'accion-manual' },
    });
    const cuerpo = JSON.parse(cuerpoDelAviso(aviso)) as {
      cobro: { monto: string; pago: { monto: string; confirmadoPor: string } };
    };
    expect(cuerpo.cobro.monto).toBe('123.45');
    expect(cuerpo.cobro.pago.monto).toBe('100.00');
    // Una resolución manual se nombra como en la API, y no se disfraza de automática.
    expect(cuerpo.cobro.pago.confirmadoPor).toBe('revision-manual');
  });

  it('el monto va como texto decimal, nunca como número', () => {
    // 150.50 como `number` se serializa "150.5" y pierde la forma del importe.
    expect(cuerpoDelAviso(unAviso())).toContain('"monto":"150.50"');
    expect(
      cuerpoDelAviso(unAviso({ pago: { ...unAviso().pago, montoCentavos: 5 as Centavos } })),
    ).toContain('"monto":"0.05"');
  });

  it('traduce el riel a su nombre público, no al interno del dominio', () => {
    // `watcher-baneco` describe nuestra implementación; filtrarlo ataría el
    // contrato a ella.
    expect(cuerpoDelAviso(unAviso())).toContain('"riel":"api-baneco"');
    expect(cuerpoDelAviso(unAviso({ pago: { ...unAviso().pago, riel: null } }))).toContain('"riel":null');
  });

  it('un riel simulado sale como «simulado»: solo existe en el demo', () => {
    expect(
      cuerpoDelAviso(unAviso({ pago: { ...unAviso().pago, riel: 'watcher-simulado' } })),
    ).toContain('"riel":"simulado"');
  });
});

describe('NotificadorHttp', () => {
  it('entrega firmado, y la firma verifica contra el cuerpo exacto', async () => {
    const { transporte, pedidos } = transporteQueResponde(200);
    const notificador = new NotificadorHttp(new Map([['novuchat', DESTINO]]), () => AHORA, transporte);

    const r = await notificador.entregar(unAviso());
    expect(esExito(r) && r.valor).toBe('ENTREGADO');

    const pedido = pedidos[0];
    expect(pedido?.url).toBe(DESTINO.url);
    const cabecera = pedido?.headers[CABECERA_FIRMA] ?? '';
    expect(verificarFirma(pedido?.body ?? '', cabecera, SECRETO, AHORA)).toBe(true);
    // Y no verifica con otro secreto: la firma es de este consumidor.
    expect(verificarFirma(pedido?.body ?? '', cabecera, 'otro-secreto-de-mentira-distinto', AHORA)).toBe(false);
  });

  it('un consumidor sin destino no es una falla', async () => {
    const { transporte, pedidos } = transporteQueResponde(200);
    const notificador = new NotificadorHttp(new Map(), () => AHORA, transporte);

    const r = await notificador.entregar(unAviso());
    expect(esExito(r) && r.valor).toBe('SIN_DESTINO');
    expect(pedidos).toHaveLength(0);
  });

  it('el aviso va al destino de SU consumidor, no al de otro', async () => {
    const { transporte, pedidos } = transporteQueResponde(200);
    const otro: Destino = { consumidorId: 'otra-app', url: 'https://otra.example/hook', secreto: SECRETO };
    const notificador = new NotificadorHttp(
      new Map([
        ['novuchat', DESTINO],
        ['otra-app', otro],
      ]),
      () => AHORA,
      transporte,
    );

    await notificador.entregar(unAviso({ consumidorId: 'otra-app' }));
    expect(pedidos[0]?.url).toBe(otro.url);
  });

  it.each([
    [500, 'INDISPONIBLE'],
    [503, 'INDISPONIBLE'],
    [404, 'RECHAZADO_POR_PROVEEDOR'],
    [401, 'RECHAZADO_POR_PROVEEDOR'],
  ])('un HTTP %i se reporta como %s y es reintentable', async (status, tipo) => {
    // Hasta un 404 se reintenta: puede ser un despliegue a medio camino, y
    // abandonar un aviso por un código es perderlo para siempre.
    const { transporte } = transporteQueResponde(status);
    const notificador = new NotificadorHttp(new Map([['novuchat', DESTINO]]), () => AHORA, transporte);

    const r = await notificador.entregar(unAviso());
    expect(esExito(r)).toBe(false);
    expect(!esExito(r) && r.error.tipo).toBe(tipo);
    expect(!esExito(r) && r.error.reintentable).toBe(true);
  });

  it('un consumidor inalcanzable se reporta sin transportar el motivo crudo', async () => {
    const transporte: Transporte = () => Promise.reject(new Error('ENOTFOUND novuchat.example'));
    const notificador = new NotificadorHttp(new Map([['novuchat', DESTINO]]), () => AHORA, transporte);

    const r = await notificador.entregar(unAviso());
    expect(esExito(r)).toBe(false);
    // El texto de la excepción puede traer cualquier cosa; no llega al error.
    expect(JSON.stringify(r)).not.toContain('ENOTFOUND');
    expect(!esExito(r) && r.error.reintentable).toBe(true);
  });

  it('no sigue redirecciones: pide `redirect: error` al transporte', async () => {
    // El servidor del consumidor es ajeno. Un 307 hacia 127.0.0.1 haría que el
    // POST salga desde adentro de la máquina del dueño, cruzando el loopback
    // en el que se apoya "la API escucha solo en 127.0.0.1".
    let pedido: Parameters<Transporte>[1] | undefined;
    const transporte: Transporte = (_url, opciones) => {
      pedido = opciones;
      return Promise.resolve({ status: 200, descartarCuerpo: () => Promise.resolve() });
    };
    const notificador = new NotificadorHttp(new Map([['novuchat', DESTINO]]), () => AHORA, transporte);

    await notificador.entregar(unAviso());
    expect(pedido?.redirect).toBe('error');
  });

  it('una redirección rechazada por el transporte es un fallo reintentable', async () => {
    const transporte: Transporte = () => Promise.reject(new TypeError('redirect mode is set to error'));
    const notificador = new NotificadorHttp(new Map([['novuchat', DESTINO]]), () => AHORA, transporte);

    const r = await notificador.entregar(unAviso());
    expect(esExito(r)).toBe(false);
    expect(!esExito(r) && r.error.reintentable).toBe(true);
  });

  it('lo que conteste el consumidor no viaja en el resultado', async () => {
    const { transporte } = transporteQueResponde(500);
    const notificador = new NotificadorHttp(new Map([['novuchat', DESTINO]]), () => AHORA, transporte);

    const r = await notificador.entregar(unAviso());
    expect(JSON.stringify(r)).not.toContain('lo que conteste el consumidor');
  });
});

describe('el transporte real (fetch), contra un servidor local', () => {
  /** Servidor HTTP de prueba en 127.0.0.1; devuelve lo que recibió. */
  async function servidor(responder: (res: ServerResponse) => void) {
    const recibidos: { cabeceras: IncomingMessage['headers']; cuerpo: string }[] = [];
    const http = createServer((req, res) => {
      const trozos: Buffer[] = [];
      req.on('data', (t: Buffer) => trozos.push(t));
      req.on('end', () => {
        recibidos.push({ cabeceras: req.headers, cuerpo: Buffer.concat(trozos).toString('utf8') });
        responder(res);
      });
    });
    await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
    const { port } = http.address() as AddressInfo;
    const destino: Destino = { ...DESTINO, url: `http://127.0.0.1:${String(port)}/avisos` };
    return {
      destino,
      recibidos,
      cerrar: () => new Promise<void>((ok) => http.close(() => { ok(); })),
    };
  }

  it('entrega firmado: el cuerpo y la firma que llegan se verifican con el secreto', async () => {
    const s = await servidor((res) => res.writeHead(204).end());
    try {
      const r = await new NotificadorHttp(new Map([['novuchat', s.destino]]), () => AHORA).entregar(unAviso());
      expect(esExito(r) && r.valor).toBe('ENTREGADO');
      const recibido = s.recibidos[0];
      const firma = recibido?.cabeceras[CABECERA_FIRMA.toLowerCase()];
      expect(typeof firma === 'string' && recibido !== undefined && verificarFirma(recibido.cuerpo, firma, SECRETO, AHORA)).toBe(true);
    } finally {
      await s.cerrar();
    }
  });

  it('un 3xx es un fallo: no se sigue la redirección, ni se manda el aviso a otro lado', async () => {
    const otro = await servidor((res) => res.writeHead(204).end());
    const s = await servidor((res) => {
      res.writeHead(302, { Location: otro.destino.url }).end();
    });
    try {
      const r = await new NotificadorHttp(new Map([['novuchat', s.destino]]), () => AHORA).entregar(unAviso());
      expect(esExito(r)).toBe(false);
      expect(s.recibidos).toHaveLength(1);
      // Si se siguiera la redirección, el otro servidor recibiría el aviso.
      expect(otro.recibidos).toHaveLength(0);
    } finally {
      await s.cerrar();
      await otro.cerrar();
    }
  });

  it('un 500 es un fallo reintentable', async () => {
    const s = await servidor((res) => res.writeHead(500).end('x'.repeat(1000)));
    try {
      const r = await new NotificadorHttp(new Map([['novuchat', s.destino]]), () => AHORA).entregar(unAviso());
      expect(!esExito(r) && r.error.tipo).toBe('INDISPONIBLE');
    } finally {
      await s.cerrar();
    }
  });
});
