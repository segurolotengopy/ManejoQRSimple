/**
 * Autenticación y caché del token del BNB.
 *
 * El token vive solo en memoria. La especificación no declara su vigencia: se
 * usa el `exp` del propio token y, si no se puede leer, se conserva hasta que
 * el banco responda 401 (el cliente renueva una vez).
 *
 * No se conoce el límite de intentos del banco, así que ningún camino puede
 * repetir el inicio de sesión en bucle:
 * - un **rechazo** de las credenciales corta hasta reiniciar el proceso;
 * - una respuesta sin token (5xx, 408, 429, no JSON, forma inesperada) espera
 *   cada vez más y, al llegar a `MAX_INTENTOS_SIN_TOKEN`, también corta;
 * - la red caída espera cada vez más, sin contar para el tope;
 * - ante un 401 en una operación se renueva una vez, y si el token nuevo
 *   también se rechaza, se corta.
 * El conteo vive en memoria: un reinicio lo pone en cero.
 */

import { esExito, exito, fallo, type ErrorPuerto, type Resultado } from '@mqs/qr-core';

import { errorDeEstado, errorPuerto, type Transporte } from '../client/http.js';
import type { ConfigBnb } from '../config.js';
import { respuestaToken } from '../schemas.js';

const MARGEN_RENOVACION_MS = 60_000;
const ESPERA_BASE_MS = 30_000;
const ESPERA_MAXIMA_MS = 15 * 60_000;
export const MAX_INTENTOS_SIN_TOKEN = 5;

export class ProveedorDeTokenBnb {
  private token: string | null = null;
  private venceEn = 0;
  private rechazo: ErrorPuerto | null = null;
  private fallos = 0;
  private sinToken = 0;
  private ultimoFallo: ErrorPuerto | null = null;
  private noAntesDe = 0;
  private emitidos = 0;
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

  /** Cuántos tokens se emitieron: identifica con cuál se hizo una llamada. */
  get generacion(): number {
    return this.emitidos;
  }

  /**
   * El banco respondió 401 al token de la generación `usada`. Si otra llamada
   * ya lo reemplazó, se usa ese sin volver a iniciar sesión.
   */
  async renovarTras401(usada: number): Promise<Resultado<string, ErrorPuerto>> {
    if (this.rechazo === null && this.token !== null && usada !== this.emitidos) {
      return exito(this.token);
    }
    return this.renovar();
  }

  /** Un token recién emitido también fue rechazado: no se inicia sesión de nuevo. */
  cortar(): ErrorPuerto {
    this.token = null;
    this.rechazo ??= errorPuerto(
      'NO_AUTORIZADO',
      'el banco rechazó un token recién emitido; revisar la cuenta y reiniciar',
      false,
    );
    return this.rechazo;
  }

  /** Autentica de nuevo. Las llamadas simultáneas comparten un solo intento. */
  async renovar(): Promise<Resultado<string, ErrorPuerto>> {
    if (this.rechazo !== null) {
      return fallo(this.rechazo);
    }
    if (this.ultimoFallo !== null && this.reloj().getTime() < this.noAntesDe) {
      return fallo(this.ultimoFallo);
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
      // Sin respuesta del banco no hubo intento que contar; lo ilegible sí.
      return this.esperar(respuesta.error, respuesta.error.tipo !== 'INDISPONIBLE');
    }

    const { status, cuerpo } = respuesta.valor;
    if (status !== 200) {
      if (status === 408 || status === 429 || status >= 500) {
        return this.esperar(
          errorPuerto('INDISPONIBLE', `el banco respondió HTTP ${String(status)}`, true),
          true,
        );
      }
      const error = errorDeEstado(status);
      if (status >= 400) {
        this.rechazo = error;
        return fallo(error);
      }
      return this.esperar(error, true);
    }
    const validada = respuestaToken.safeParse(cuerpo);
    if (!validada.success) {
      return this.esperar(
        errorPuerto('RESPUESTA_INVALIDA', 'la autenticación no tiene la forma esperada', false),
        true,
      );
    }
    const token = validada.data.message;
    if (!validada.data.success || token === null || token === undefined || token === '') {
      // El mensaje del banco puede nombrar al usuario: no se propaga.
      this.rechazo = errorPuerto('NO_AUTORIZADO', 'el banco rechazó las credenciales', false);
      return fallo(this.rechazo);
    }

    const exp = leerExp(token);
    this.token = token;
    this.emitidos += 1;
    this.fallos = 0;
    this.sinToken = 0;
    this.ultimoFallo = null;
    this.venceEn = exp === null ? Number.POSITIVE_INFINITY : exp * 1000 - MARGEN_RENOVACION_MS;
    return exito(token);
  }

  /** Anota un intento fallido que se podrá repetir, pero no enseguida. */
  private esperar(error: ErrorPuerto, cuenta: boolean): Resultado<string, ErrorPuerto> {
    this.fallos += 1;
    if (cuenta) this.sinToken += 1;
    if (this.sinToken >= MAX_INTENTOS_SIN_TOKEN) {
      this.rechazo = errorPuerto(
        'NO_AUTORIZADO',
        'demasiados inicios de sesión sin token; revisar y reiniciar',
        false,
      );
      return fallo(this.rechazo);
    }
    this.ultimoFallo = error;
    this.noAntesDe =
      this.reloj().getTime() + Math.min(ESPERA_BASE_MS * 2 ** (this.fallos - 1), ESPERA_MAXIMA_MS);
    return fallo(error);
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
