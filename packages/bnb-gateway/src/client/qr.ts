/**
 * Las cuatro operaciones de QR de la especificación «Medio de Pago QR V2».
 */

import { esExito, exito, fallo, type ErrorPuerto, type Resultado } from '@mqs/qr-core';
import type { z } from 'zod';

import type { ProveedorDeTokenBnb } from '../auth/token.js';
import type { ConfigBnb } from '../config.js';
import {
  respuestaEstado,
  respuestaGenerar,
  respuestaLista,
  sobre,
  type EstadoDeQrBnb,
  type FilaQr,
  type SolicitudGenerarBnb,
} from '../schemas.js';
import { errorDeEstado, errorPuerto, type Transporte } from './http.js';

const RUTA = '/QRSimple.API/api/v1/main';

export class ClienteBnb {
  constructor(
    private readonly config: ConfigBnb,
    private readonly transporte: Transporte,
    private readonly tokens: ProveedorDeTokenBnb,
  ) {}

  async generarQr(
    solicitud: SolicitudGenerarBnb,
  ): Promise<Resultado<{ readonly qrId: string; readonly png: string | null }, ErrorPuerto>> {
    const r = await this.llamar('getQRWithImageAsync', solicitud, respuestaGenerar);
    if (!esExito(r)) return r;
    return exito({ qrId: r.valor.id, png: r.valor.qr ?? null });
  }

  async estadoQr(qrId: string): Promise<Resultado<EstadoDeQrBnb, ErrorPuerto>> {
    return this.llamar('getQRStatusAsync', { qrId: Number(qrId) }, respuestaEstado);
  }

  /** `dia` en `yyyy-MM-dd`: los QR **generados** ese día. */
  async qrsGenerados(dia: string): Promise<Resultado<readonly FilaQr[], ErrorPuerto>> {
    const r = await this.llamar('getQRbyGenerationDateAsync', { generationDate: dia }, respuestaLista);
    if (!esExito(r)) return r;
    return exito(r.valor.dTOqrDetails);
  }

  async cancelarQr(qrId: string): Promise<Resultado<void, ErrorPuerto>> {
    const r = await this.llamar('CancelQRByIdAsync', { qrId: Number(qrId) }, sobre);
    return esExito(r) ? exito(undefined) : r;
  }

  private async llamar<S extends z.ZodType>(
    operacion: string,
    cuerpo: unknown,
    esquema: S,
  ): Promise<Resultado<z.infer<S>, ErrorPuerto>> {
    const url = `${this.config.baseUrl}${RUTA}/${operacion}`;
    const enviar = async (token: string) =>
      this.transporte({ metodo: 'POST', url, cuerpo, token });

    const token = await this.tokens.obtener();
    if (!esExito(token)) return token;
    const usada = this.tokens.generacion;
    let respuesta = await enviar(token.valor);

    // Un único reintento con token nuevo ante 401: el banco no ejecutó nada.
    if (esExito(respuesta) && respuesta.valor.status === 401) {
      const nuevo = await this.tokens.renovarTras401(usada);
      if (!esExito(nuevo)) return nuevo;
      respuesta = await enviar(nuevo.valor);
      if (esExito(respuesta) && respuesta.valor.status === 401) {
        return fallo(this.tokens.cortar());
      }
    }
    if (!esExito(respuesta)) return respuesta;
    if (respuesta.valor.status !== 200) return fallo(errorDeEstado(respuesta.valor.status));

    const general = sobre.safeParse(respuesta.valor.cuerpo);
    if (general.success && !general.data.success) {
      return fallo(
        errorPuerto('RECHAZADO_POR_PROVEEDOR', `el banco rechazó ${operacion}`, false),
      );
    }
    const validada = esquema.safeParse(respuesta.valor.cuerpo);
    if (!general.success || !validada.success) {
      return fallo(
        errorPuerto('RESPUESTA_INVALIDA', `${operacion} respondió con una forma inesperada`, false),
      );
    }
    return exito(validada.data);
  }
}
