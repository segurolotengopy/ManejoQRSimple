/**
 * Autenticación y caché del token del BNB.
 *
 * El token vive solo en memoria. La especificación no declara su vigencia: se
 * usa el `exp` del propio token y, si no se puede leer, se conserva hasta que
 * el banco responda 401 (el cliente renueva una vez).
 *
 * Un inicio de sesión **rechazado** no se reintenta hasta reiniciar el proceso:
 * no se conoce el límite de intentos y un bucle podría bloquear al usuario.
 */

import { esExito, exito, fallo, type ErrorPuerto, type Resultado } from '@mqs/qr-core';

import { errorDeEstado, errorPuerto, type Transporte } from '../client/http.js';
import type { ConfigBnb } from '../config.js';
import { respuestaToken } from '../schemas.js';

const MARGEN_RENOVACION_MS = 60_000;

export class ProveedorDeTokenBnb {
  private token: string | null = null;
  private venceEn = 0;
  private rechazo: ErrorPuerto | null = null;
  private enCurso: Promise<Resultado<string, ErrorPuerto>> | null = null;

  constructor(
    private readonly config: ConfigBnb,
    private readonly transporte: Transporte,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async obtener(): Promise<Resultado<string, ErrorPuerto>> {
    if (this.token !== null && this.reloj().getTime() < this.venceEn) {
      return exito(this.token);
    }
    return this.renovar();
  }

  /** Autentica de nuevo. Las llamadas simultáneas comparten un solo intento. */
  async renovar(): Promise<Resultado<string, ErrorPuerto>> {
    if (this.rechazo !== null) {
      return fallo(this.rechazo);
    }
    this.enCurso ??= this.autenticar().finally(() => {
      this.enCurso = null;
    });
    return this.enCurso;
  }

  private async autenticar(): Promise<Resultado<string, ErrorPuerto>> {
    this.token = null;
    const respuesta = await this.transporte({
      metodo: 'POST',
      url: `${this.config.baseUrl}/ClientAuthentication.API/api/v1/auth/token`,
      cuerpo: {
        accountId: this.config.accountId.revelar(),
        authorizationId: this.config.authorizationId.revelar(),
      },
    });
    if (!esExito(respuesta)) {
      return respuesta;
    }

    const { status, cuerpo } = respuesta.valor;
    if (status !== 200) {
      const error = errorDeEstado(status);
      if (status >= 400 && status < 500) this.rechazo = error;
      return fallo(error);
    }
    const validada = respuestaToken.safeParse(cuerpo);
    if (!validada.success) {
      return fallo(errorPuerto('RESPUESTA_INVALIDA', 'la autenticación no tiene la forma esperada', false));
    }
    const token = validada.data.message;
    if (!validada.data.success || token === null || token === undefined || token === '') {
      // El mensaje del banco puede nombrar al usuario: no se propaga.
      this.rechazo = errorPuerto('NO_AUTORIZADO', 'el banco rechazó las credenciales', false);
      return fallo(this.rechazo);
    }

    const exp = leerExp(token);
    this.token = token;
    this.venceEn = exp === null ? Number.POSITIVE_INFINITY : exp * 1000 - MARGEN_RENOVACION_MS;
    return exito(token);
  }
}

/** Lee el `exp` del JWT sin verificar la firma: solo sirve para saber cuándo renovar. */
export function leerExp(token: string): number | null {
  const payload = token.split('.')[1];
  if (payload === undefined) return null;
  try {
    const json: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof json !== 'object' || json === null || !('exp' in json)) return null;
    return typeof json.exp === 'number' && Number.isFinite(json.exp) ? json.exp : null;
  } catch {
    return null;
  }
}
