/**
 * El paso de avisos de cada vuelta del satélite (docs/10 §4.6).
 *
 * Va después del cierre y no antes: primero se establece qué se confirmó,
 * después se cuenta. Y va acá y no dentro de la confirmación misma para que un
 * consumidor caído no pueda demorar ni hacer fracasar un cobro.
 *
 * Sin reglas de negocio: llama al caso de uso y decide qué dejar en el log.
 * Está aparte de `main.ts` para poder probar qué se registra y qué no.
 */

import { describirAvisos, entregarAvisos, esExito, type DepsAviso } from '@mqs/qr-core';

export type Registrar = (nivel: 'info' | 'aviso' | 'error', texto: string) => void;

export async function pasoDeAvisos(
  deps: DepsAviso,
  ahora: Date,
  registrar: Registrar,
): Promise<void> {
  const avisados = await entregarAvisos(deps, ahora);
  if (!esExito(avisados)) {
    registrar('error', `  ! no se pudieron entregar los avisos (${avisados.error.tipo}); se reintenta.`);
    return;
  }
  if (avisados.valor.intentados === 0 && avisados.valor.pospuestos === 0) {
    return;
  }

  registrar('info', `avisos: ${describirAvisos(avisados.valor)}`);
  for (const consumidor of avisados.valor.consumidoresSinDestino) {
    // Es lo normal si el consumidor prefiere consultar; si no, delata una
    // variable CONSUMIDOR_AVISO_* con el nombre mal escrito.
    registrar('aviso', `  ! consumidor "${consumidor}" sin destino de aviso: sus avisos se cierran sin entregar.`);
  }
  if (avisados.valor.pospuestos > 0) {
    registrar(
      'aviso',
      `  ! ${String(avisados.valor.pospuestos)} aviso(s) quedan para la próxima pasada (se agotó el presupuesto de tiempo).`,
    );
  }
  for (const id of avisados.valor.inconsistentes) {
    // Se encoló un aviso y el cobro ya no lo sostiene. No se entrega nada, y
    // no se deja pasar en silencio.
    registrar('error', `  ! aviso ${id} cerrado sin entregar: el cobro no está confirmado o su evidencia no trae el monto.`);
  }
}
