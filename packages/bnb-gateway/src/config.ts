/**
 * Configuración del adaptador del BNB, leída del entorno.
 *
 * Las dos credenciales se envuelven en `Secreto` al leerlas (regla #2). Los
 * errores nombran la variable, nunca su valor. La URL no tiene valor por
 * defecto: la de producción no está en la especificación y no se inventa.
 */

import { exito, fallo, type Resultado } from '@mqs/qr-core';

import { Secreto } from './secreto.js';

export type AmbienteBnb = 'test' | 'prod';

export type ConfigBnb = {
  readonly ambiente: AmbienteBnb;
  readonly baseUrl: string;
  readonly accountId: Secreto;
  readonly authorizationId: Secreto;
};

export type ErrorConfigBnb =
  | { readonly tipo: 'FALTA_VARIABLE'; readonly variable: string }
  | { readonly tipo: 'VARIABLE_INVALIDA'; readonly variable: string; readonly motivo: string };

export function leerConfigBnb(
  entorno: Readonly<Record<string, string | undefined>>,
): Resultado<ConfigBnb, ErrorConfigBnb> {
  const ambiente = entorno['BNB_ENV'] ?? 'test';
  if (ambiente !== 'test' && ambiente !== 'prod') {
    return fallo({ tipo: 'VARIABLE_INVALIDA', variable: 'BNB_ENV', motivo: 'debe ser "test" o "prod"' });
  }
  const prefijo = ambiente === 'test' ? 'BNB_TEST_' : 'BNB_PROD_';

  const requerida = (sufijo: string): Resultado<string, ErrorConfigBnb> => {
    const variable = `${prefijo}${sufijo}`;
    const valor = entorno[variable]?.trim();
    if (valor === undefined || valor === '') {
      return fallo({ tipo: 'FALTA_VARIABLE', variable });
    }
    // Un marcador sin reemplazar sería un inicio de sesión fallido, que puede bloquear al usuario.
    if (valor.startsWith('<') && valor.endsWith('>')) {
      return fallo({
        tipo: 'VARIABLE_INVALIDA',
        variable,
        motivo: 'parece un marcador <…> de la plantilla sin reemplazar',
      });
    }
    return exito(valor);
  };

  const url = requerida('BASE_URL');
  if (!url.ok) return url;
  const base = validarUrl(url.valor, entorno['BNB_ENV'] === 'test');
  if (base === null) {
    return fallo({
      tipo: 'VARIABLE_INVALIDA',
      variable: `${prefijo}BASE_URL`,
      motivo:
        'debe ser https (http solo en localhost o con BNB_ENV=test declarado), sin usuario, clave, query ni fragmento',
    });
  }

  const accountId = requerida('ACCOUNT_ID');
  if (!accountId.ok) return accountId;
  const authorizationId = requerida('AUTHORIZATION_ID');
  if (!authorizationId.ok) return authorizationId;

  return exito({
    ambiente,
    baseUrl: base,
    accountId: new Secreto(accountId.valor),
    authorizationId: new Secreto(authorizationId.valor),
  });
}

function validarUrl(texto: string, esTestDeclarado: boolean): string | null {
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    return null;
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  // El TEST del BNB solo documenta http: exige BNB_ENV=test escrito, la ausencia no alcanza.
  const httpAdmitido = local || esTestDeclarado;
  const protocoloValido = url.protocol === 'https:' || (httpAdmitido && url.protocol === 'http:');
  if (!protocoloValido || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return null;
  }
  // A mano y no con una expresión regular: evita backtracking polinómico.
  let fin = url.href.length;
  while (fin > 0 && url.href[fin - 1] === '/') fin -= 1;
  return url.href.slice(0, fin);
}

/** Descripción segura para logs. */
export function describirBnb(config: ConfigBnb): string {
  return `BNB[${config.ambiente}] ${config.baseUrl}`;
}
