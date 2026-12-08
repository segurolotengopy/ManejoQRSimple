import { describe, expect, it, vi } from 'vitest';

import { bnbAviso, crearManejador, REGION } from './funcion.js';
import type { Peticion, Respuesta } from './tipos.js';

function respuestaDoble() {
  const res = {
    status: vi.fn(() => res),
    json: vi.fn(),
    end: vi.fn(),
  };
  return res;
}

const solicitud = {
  method: 'POST',
  path: '/x/ReceiveNotification',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
  rawBody: Buffer.from('{}'),
};

describe('función bnbAviso', () => {
  it('queda declarada con los límites acordados', () => {
    expect(REGION).toBe('us-central1');
    expect(bnbAviso.__endpoint).toMatchObject({
      platform: 'gcfv2',
      region: [REGION],
      maxInstances: 2,
      minInstances: 0,
      availableMemoryMb: 256,
      timeoutSeconds: 10,
      serviceAccountEmail: 'bnb-aviso-run@manejoqrsimple.iam.gserviceaccount.com',
      httpsTrigger: { invoker: ['public'] },
      secretEnvironmentVariables: [{ key: 'BNB_AVISO_SECRETO_RUTA' }],
    });
  });

  it('pasa al receptor el cuerpo crudo y las cabeceras que se validan', async () => {
    const recibir = vi.fn((_p: Peticion): Promise<Respuesta> => Promise.resolve({ status: 404 }));
    await crearManejador(recibir)(solicitud, respuestaDoble());
    expect(recibir).toHaveBeenCalledWith({
      metodo: 'POST',
      ruta: '/x/ReceiveNotification',
      contentType: 'application/json',
      xForwardedFor: '203.0.113.5',
      rawBody: solicitud.rawBody,
    });
  });

  it('un 404 sale sin cuerpo', async () => {
    const res = respuestaDoble();
    await crearManejador(() => Promise.resolve({ status: 404 }))(solicitud, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.end).toHaveBeenCalledWith();
    expect(res.json).not.toHaveBeenCalled();
  });

  it('un 200 sale con el JSON que espera el banco', async () => {
    const res = respuestaDoble();
    const cuerpo = { success: true, message: 'OK' };
    await crearManejador(() => Promise.resolve({ status: 200, cuerpo }))(solicitud, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(cuerpo);
  });
});
