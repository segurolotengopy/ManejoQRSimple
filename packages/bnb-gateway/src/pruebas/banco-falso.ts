/**
 * Un BNB falso para las pruebas, con la forma de las respuestas de la
 * especificación y valores inventados. Jamás se llama al banco real.
 */

import { exito } from '@mqs/qr-core';

import { PaymentWatcherBnb, QrProviderBnb, type AlmacenImagenQrBnb } from '../adaptadores.js';
import { ProveedorDeTokenBnb } from '../auth/token.js';
import type { PeticionHttp, Transporte } from '../client/http.js';
import { ClienteBnb } from '../client/qr.js';
import { leerConfigBnb, type ConfigBnb } from '../config.js';

export const AHORA = new Date('2026-08-27T12:00:00.000Z');

export const ENTORNO_FALSO = {
  BNB_ENV: 'test',
  BNB_TEST_BASE_URL: 'https://banco-falso.invalid',
  BNB_TEST_ACCOUNT_ID: 'cuenta-de-mentira',
  BNB_TEST_AUTHORIZATION_ID: 'clave-de-mentira',
};

export function configFalsa(): ConfigBnb {
  const r = leerConfigBnb(ENTORNO_FALSO);
  if (!r.ok) throw new Error('la configuración falsa debería ser válida');
  return r.valor;
}

export type Fila = Record<string, unknown>;

export function filaPagada(sobrescribir: Fila = {}): Fila {
  return {
    id: 51,
    amount: 123.45,
    currency: 'BOB',
    generationDate: '2026-08-27T07:00:00',
    expirationDate: '2026-08-28T00:00:00',
    statusId: 2,
    transactionDate: '2026-08-27T07:30:00',
    sourceBank: 'BANCO QUE NO DEBE SALIR',
    gloss: 'Pago de prueba',
    destinationAccountNumber: 1,
    notificationSuccess: false,
    notificationResponse: 'respuesta que no debe salir',
    voucherId: 'AB12CD34EF',
    ...sobrescribir,
  };
}

export class BancoFalso {
  readonly peticiones: PeticionHttp[] = [];
  /** Estado de cada QR conocido. */
  readonly estados = new Map<number, { statusId: number; voucherId: string | null }>();
  /** Filas por fecha de generación. */
  readonly listas = new Map<string, Fila[]>();
  /** Respuestas forzadas por operación (se consumen en orden). */
  readonly forzadas = new Map<string, { status: number; cuerpo: unknown }[]>();
  private siguiente = 51;

  forzar(operacion: string, cuerpo: unknown, status = 200): void {
    const cola = this.forzadas.get(operacion) ?? [];
    cola.push({ status, cuerpo });
    this.forzadas.set(operacion, cola);
  }

  llamadas(operacion: string): PeticionHttp[] {
    return this.peticiones.filter((p) => p.url.endsWith(`/${operacion}`));
  }

  readonly transporte: Transporte = (peticion) => {
    this.peticiones.push(peticion);
    const operacion = peticion.url.split('/').at(-1) ?? '';
    const forzada = this.forzadas.get(operacion)?.shift();
    return Promise.resolve(exito(forzada ?? { status: 200, cuerpo: this.responder(operacion, peticion.cuerpo) }));
  };

  private responder(operacion: string, cuerpo: unknown): unknown {
    const pedido = cuerpo as { qrId?: number; generationDate?: string };
    const qr = this.estados.get(pedido.qrId ?? -1);
    switch (operacion) {
      case 'token':
        return { success: true, message: 'token-de-mentira' };
      case 'getQRWithImageAsync': {
        const id = this.siguiente++;
        this.estados.set(id, { statusId: 1, voucherId: null });
        return { id: String(id), qr: 'iVBORw0KGgo=', success: true, message: null };
      }
      case 'getQRStatusAsync':
        if (qr === undefined) return { success: false, message: 'no existe' };
        return { id: pedido.qrId, ...qr, expirationDate: '2026-08-28T00:00:00', success: true, message: null };
      case 'getQRbyGenerationDateAsync':
        return { dTOqrDetails: this.listas.get(pedido.generationDate ?? '') ?? [], success: true, message: null };
      case 'CancelQRByIdAsync':
        if (qr !== undefined && qr.statusId !== 2) qr.statusId = 3;
        return { success: qr !== undefined && qr.statusId !== 2, message: null };
      default:
        return { success: false, message: 'operación desconocida' };
    }
  }
}

export function armarBnb(almacen: AlmacenImagenQrBnb | null = null) {
  const banco = new BancoFalso();
  const config = configFalsa();
  const reloj = () => AHORA;
  const cliente = new ClienteBnb(config, banco.transporte, new ProveedorDeTokenBnb(config, banco.transporte, reloj));
  return {
    banco,
    cliente,
    proveedor: new QrProviderBnb(cliente, reloj, almacen),
    watcher: new PaymentWatcherBnb(cliente, reloj),
  };
}
