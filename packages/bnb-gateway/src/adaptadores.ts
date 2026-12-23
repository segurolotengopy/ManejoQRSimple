/**
 * Los puertos del dominio sobre la API del BNB. Todo lo que no se sabe del
 * banco se resuelve del lado seguro: ante la duda no hay detección y no se da
 * por anulado un QR.
 */

import { createHash } from 'node:crypto';

import {
  aDecimalBob,
  esExito,
  exito,
  fallo,
  type DeteccionDePago,
  type ErrorPuerto,
  type PaymentWatcher,
  type QrEmitido,
  type QrProvider,
  type Resultado,
  type SolicitudQr,
} from '@mqs/qr-core';

import { errorPuerto } from './client/http.js';
import type { ClienteBnb } from './client/qr.js';
import { aDeteccionBnb, aFechaBnb, codigoDePago, diasAntes } from './mapeo.js';
import { ESTADO_QR_BNB, type FilaQr } from './schemas.js';

export type AlmacenImagenQrBnb = (qrId: string, pngBase64: string) => Promise<string | null>;

/**
 * Vigencia máxima de un QR del BNB. La lista de pagos es por fecha de
 * generación: acotar la vigencia es lo que permite encontrar siempre el pago.
 */
export const VIGENCIA_MAXIMA_BNB_MS = 24 * 3_600_000;

/** El banco usa ids numéricos; cualquier otra referencia no es de este riel. */
const REFERENCIA_BNB = /^\d{1,15}$/;

export class QrProviderBnb implements QrProvider {
  readonly origen = 'api-bnb' as const;

  constructor(
    private readonly cliente: ClienteBnb,
    private readonly reloj: () => Date = () => new Date(),
    private readonly almacen: AlmacenImagenQrBnb | null = null,
  ) {}

  async emitir(solicitud: SolicitudQr): Promise<Resultado<QrEmitido, ErrorPuerto>> {
    const emitidoEn = this.reloj();
    if (solicitud.venceEn.getTime() - emitidoEn.getTime() > VIGENCIA_MAXIMA_BNB_MS) {
      return fallo(
        errorPuerto('RECHAZADO_POR_PROVEEDOR', 'un QR del BNB no puede durar más de 24 horas', false),
      );
    }

    const respuesta = await this.cliente.generarQr({
      currency: 'BOB',
      gloss: solicitud.concepto,
      // Centavos → decimal por aritmética entera; el número existe solo en el cable.
      amount: Number(aDecimalBob(solicitud.montoCentavos)),
      singleUse: true,
      expirationDate: aFechaBnb(solicitud.venceEn),
      destinationAccountId: '1',
    });
    if (!esExito(respuesta)) return respuesta;

    const { qrId, png } = respuesta.valor;
    const imagenRef = png === null || this.almacen === null ? null : await this.almacen(qrId, png);
    const hashImagen =
      imagenRef === null || png === null
        ? null
        : createHash('sha256').update(Buffer.from(png, 'base64')).digest('hex');

    return exito({
      qrVersion: solicitud.qrVersion,
      referenciaProveedor: qrId,
      emitidoEn,
      venceEn: solicitud.venceEn,
      origen: this.origen,
      imagenRef,
      hashImagen,
    });
  }

  /**
   * Cancela y **siempre pregunta el estado después**: el banco no documenta qué
   * responde ante un QR ya pagado, y darlo por anulado soltaría un cobro con
   * plata recibida.
   */
  async anular(referenciaProveedor: string): Promise<Resultado<void, ErrorPuerto>> {
    if (!REFERENCIA_BNB.test(referenciaProveedor)) {
      return fallo(errorPuerto('RECHAZADO_POR_PROVEEDOR', 'la referencia no es de un QR del BNB', false));
    }
    const cancelado = await this.cliente.cancelarQr(referenciaProveedor);
    const estado = await this.cliente.estadoQr(referenciaProveedor);

    if (esExito(estado) && estado.valor.statusId === ESTADO_QR_BNB.USADO) {
      return fallo(errorPuerto('RECHAZADO_POR_PROVEEDOR', 'el QR ya está pagado', false));
    }
    if (esExito(estado) && estado.valor.statusId === ESTADO_QR_BNB.EXPIRADO) {
      return exito(undefined);
    }
    if (!esExito(cancelado)) return cancelado;
    if (!esExito(estado)) {
      return fallo(
        errorPuerto('INDISPONIBLE', 'se canceló pero no se pudo comprobar el estado del QR', true),
      );
    }
    return exito(undefined);
  }
}

export class PaymentWatcherBnb implements PaymentWatcher {
  constructor(
    private readonly cliente: ClienteBnb,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  /**
   * El estado dice si se usó, pero no trae monto ni fecha: se completan con la
   * fila del mismo QR en la lista por fecha de generación.
   */
  async consultarCobro(
    referenciaProveedor: string,
  ): Promise<Resultado<DeteccionDePago | null, ErrorPuerto>> {
    if (!REFERENCIA_BNB.test(referenciaProveedor)) return exito(null);

    const estado = await this.cliente.estadoQr(referenciaProveedor);
    if (!esExito(estado)) return estado;
    const { statusId, expirationDate, voucherId } = estado.valor;
    if (statusId === ESTADO_QR_BNB.NO_USADO || statusId === ESTADO_QR_BNB.EXPIRADO) {
      return exito(null);
    }
    if (statusId !== ESTADO_QR_BNB.USADO) {
      return invalida(`el banco informó el estado ${String(statusId)}`, false);
    }
    const voucher = codigoDePago(voucherId);
    if (voucher === null) {
      return invalida('el QR figura usado pero sin código de pago', false);
    }

    const vence = expirationDate.slice(0, 10);
    const filas: FilaQr[] = [];
    for (const atras of [0, 1, 2]) {
      const lista = await this.cliente.qrsGenerados(diasAntes(vence, atras));
      if (!esExito(lista)) return lista;
      filas.push(
        ...lista.valor.filter(
          (f) =>
            f.id === referenciaProveedor &&
            f.statusId === ESTADO_QR_BNB.USADO &&
            f.voucherId === voucher,
        ),
      );
    }

    const [fila, otra] = filas;
    if (fila === undefined) {
      return invalida('el QR figura usado pero no aparece en la lista de generados', true);
    }
    if (otra !== undefined) {
      return invalida('el QR aparece más de una vez en las listas', false);
    }
    const deteccion = aDeteccionBnb(fila, this.reloj());
    if (!esExito(deteccion)) {
      return invalida(`el pago informado no se pudo interpretar (${deteccion.error.tipo})`, false);
    }
    return exito(deteccion.valor);
  }

  /** Los pagos de los QR **generados** ese día, que es lo que ofrece el banco. */
  async listarAbonosDelDia(
    fecha: Date,
  ): Promise<Resultado<readonly DeteccionDePago[], ErrorPuerto>> {
    const lista = await this.cliente.qrsGenerados(aFechaBnb(fecha));
    if (!esExito(lista)) return lista;

    const detecciones: DeteccionDePago[] = [];
    for (const fila of lista.valor.filter((f) => f.statusId === ESTADO_QR_BNB.USADO)) {
      const deteccion = aDeteccionBnb(fila, this.reloj());
      if (!esExito(deteccion)) {
        // No se descarta en silencio: corta el día para que una persona lo mire.
        return invalida(`un pago del día no se pudo interpretar (${deteccion.error.tipo})`, false);
      }
      detecciones.push(deteccion.valor);
    }
    return exito(detecciones);
  }
}

function invalida(mensaje: string, reintentable: boolean) {
  return fallo(errorPuerto('RESPUESTA_INVALIDA', mensaje, reintentable));
}
