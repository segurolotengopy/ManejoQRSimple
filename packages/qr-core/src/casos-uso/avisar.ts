/**
 * Entrega de los avisos de confirmación a los consumidores (docs/10 §4.6).
 *
 * Dos mitades, separadas a propósito:
 *
 * - **Encolar** pasa dentro de la transición, en `aplicar()`: en cuanto un
 *   cobro de un consumidor queda guardado como `CONFIRMADO`. Nunca antes —un
 *   aviso de un pago que no llegó a registrarse sería peor que ningún aviso,
 *   porque el consumidor podría entregar lo que vendió.
 * - **Entregar** pasa después, en una pasada del satélite. Un consumidor caído
 *   no puede demorar la confirmación de un cobro ni hacerla fracasar.
 *
 * Que la entrega falle para siempre es un desenlace **aceptable**: el
 * consumidor llega al mismo resultado preguntando por `estadoCobro`, y eso es
 * exactamente lo que el contrato le promete. Lo que no es aceptable es que
 * falle en silencio, y por eso ningún aviso se abandona: se reintenta con
 * espera creciente hasta una vez por día, y los que llevan mucho pendientes
 * salen en el log de cada pasada.
 */

import { esExito, exito, fallo, type Resultado } from '../comun/resultado.js';
import {
  proximoIntento,
  type AvisoDeConfirmacion,
  type AvisoPendiente,
} from '../avisos/aviso.js';
import type { AvisosStore, NotificadorConsumidor } from '../ports/puertos.js';
import { pagoDeCobro } from './consumidores.js';
import type { Dependencias, ErrorCasoUso } from './cobrar.js';

/** Lo que necesita entregar los avisos pendientes. */
export type DepsAviso = Pick<Dependencias, 'cobros' | 'evidencia'> & {
  readonly avisos: AvisosStore;
  readonly notificador: NotificadorConsumidor;
};

/** Cuántos avisos se intentan por pasada. Acota el tiempo de una vuelta. */
export const LIMITE_AVISOS_POR_PASADA = 50;

/**
 * Cuánto tiempo, como máximo, se sigue **empezando** avisos en una pasada.
 *
 * La entrega es secuencial y cada intento puede tardar hasta el tiempo límite
 * del notificador (10 s). Sin este tope, 50 avisos a un consumidor que no
 * contesta serían ~8 minutos de pasada, y el satélite no volvería a mirar los
 * pagos en todo ese rato. Un aviso que no se empieza queda pendiente, intacto,
 * y entra en la próxima pasada. Se mide entre intentos: uno en curso no se corta.
 */
export const PRESUPUESTO_AVISOS_MS = 30_000;

export type ResumenAvisos = {
  readonly intentados: number;
  readonly entregados: readonly string[];
  /** Consumidores sin destino configurado: no hay a quién avisarle, y está bien. */
  readonly sinDestino: readonly string[];
  /**
   * Los consumidores de esos avisos, sin repetir. Para poder nombrarlos en el
   * log: un nombre de variable con un error de tipeo se ve igual que un
   * consumidor que prefiere consultar, y solo el nombre los distingue.
   */
  readonly consumidoresSinDestino: readonly string[];
  /** Avisos que no se empezaron porque se agotó el presupuesto de tiempo. */
  readonly pospuestos: number;
  /** El cobro ya no está confirmado o no es de ese consumidor: no se inventa un aviso. */
  readonly inconsistentes: readonly string[];
  /** Fallaron y se reintentan. */
  readonly reintentar: readonly string[];
  /** Pendientes totales después de esta pasada. */
  readonly pendientes: number;
};

/**
 * Intenta entregar los avisos que ya vencieron su espera.
 *
 * Cada aviso se arma **leyendo el cobro y su evidencia ahora**, no de una
 * copia guardada al encolar: si algo cambió, se avisa lo que es verdad hoy o
 * no se avisa nada.
 */
export async function entregarAvisos(
  deps: DepsAviso,
  ahora: Date,
  limite: number = LIMITE_AVISOS_POR_PASADA,
  presupuestoMs: number = PRESUPUESTO_AVISOS_MS,
  /** Milisegundos desde cualquier origen. Se inyecta para probar sin esperar. */
  reloj: () => number = Date.now,
): Promise<Resultado<ResumenAvisos, ErrorCasoUso>> {
  const pendientes = await deps.avisos.listarParaEnviar(ahora, limite);
  if (!esExito(pendientes)) {
    return fallo({ tipo: 'PUERTO', error: pendientes.error });
  }

  const entregados: string[] = [];
  const sinDestino: string[] = [];
  const inconsistentes: string[] = [];
  const reintentar: string[] = [];
  const consumidoresSinDestino = new Set<string>();
  const inicio = reloj();
  let pospuestos = 0;

  for (const [indice, aviso] of pendientes.valor.entries()) {
    // Siempre se intenta el primero: con un presupuesto de cero la pasada igual
    // avanza, en vez de quedarse mirando la cola sin entregar nada.
    if (indice > 0 && reloj() - inicio >= presupuestoMs) {
      pospuestos = pendientes.valor.length - indice;
      break;
    }
    const desenlace = await entregarUno(deps, aviso, ahora);
    switch (desenlace) {
      case 'ENTREGADO':
        entregados.push(aviso.cobroId);
        break;
      case 'SIN_DESTINO':
        sinDestino.push(aviso.cobroId);
        consumidoresSinDestino.add(aviso.consumidorId);
        break;
      case 'COBRO_INCONSISTENTE':
        inconsistentes.push(aviso.cobroId);
        break;
      case 'REINTENTAR':
        reintentar.push(aviso.cobroId);
        break;
    }
  }

  const restantes = await deps.avisos.contarPendientes();
  return exito({
    intentados: pendientes.valor.length - pospuestos,
    entregados,
    sinDestino,
    consumidoresSinDestino: [...consumidoresSinDestino],
    pospuestos,
    inconsistentes,
    reintentar,
    pendientes: esExito(restantes) ? restantes.valor : -1,
  });
}

type DesenlaceIntento = 'ENTREGADO' | 'SIN_DESTINO' | 'COBRO_INCONSISTENTE' | 'REINTENTAR';

async function entregarUno(
  deps: DepsAviso,
  aviso: AvisoPendiente,
  ahora: Date,
): Promise<DesenlaceIntento> {
  const contenido = await armarAviso(deps, aviso);
  if (contenido === null) {
    // El cobro no existe, no está confirmado o cambió de dueño. No se entrega
    // un aviso que no se puede sostener contra el estado actual; se cierra
    // para no reintentarlo eternamente, y queda con su desenlace anotado.
    await deps.avisos.cerrar(aviso.cobroId, 'COBRO_INCONSISTENTE', ahora);
    return 'COBRO_INCONSISTENTE';
  }

  const entregado = await deps.notificador.entregar(contenido);
  if (!esExito(entregado)) {
    await deps.avisos.registrarFallo(
      aviso.cobroId,
      // El tipo de falla, no el mensaje del servidor del consumidor: ese
      // podría traer cualquier cosa hasta nuestra bitácora.
      entregado.error.tipo,
      // `aviso.intentos` cuenta los fallos ANTERIORES: en el primero vale 0 y
      // toca el primer escalón. Con `+ 1` se saltaba, y los 30 s que el
      // contrato promete no se usaban nunca.
      proximoIntento(aviso.intentos, ahora),
    );
    return 'REINTENTAR';
  }

  await deps.avisos.cerrar(aviso.cobroId, entregado.valor, ahora);
  return entregado.valor;
}

/** El contenido del aviso, leído del cobro y su evidencia. `null` si no se sostiene. */
async function armarAviso(
  deps: DepsAviso,
  aviso: AvisoPendiente,
): Promise<AvisoDeConfirmacion | null> {
  const encontrado = await deps.cobros.obtener(aviso.cobroId);
  if (!esExito(encontrado) || encontrado.valor === null) {
    return null;
  }
  const cobro = encontrado.valor;
  if (cobro.estado !== 'CONFIRMADO' || cobro.consumidor?.consumidorId !== aviso.consumidorId) {
    return null;
  }

  const registros = await deps.evidencia.listarDeCobro(cobro.id);
  if (!esExito(registros)) {
    return null;
  }
  const pago = pagoDeCobro(registros.valor);
  if (pago === null || pago.montoCentavos === null) {
    // Confirmado sin rastro del pago, o sin el monto que entró. No se inventa
    // una fecha ni se cae al monto que pedía el cobro para poder mandar algo:
    // el aviso afirma que hay plata y tiene que poder decir cuánta.
    return null;
  }

  return {
    evento: 'cobro.confirmado',
    idEvento: cobro.id,
    consumidorId: aviso.consumidorId,
    cobroId: cobro.id,
    referenciaExterna: cobro.consumidor.referenciaExterna,
    montoCentavos: cobro.montoCentavos,
    // El pago con su monto: el del abono, no el del cobro. Ver `AvisoDeConfirmacion.pago`.
    pago: {
      confirmadoEn: pago.confirmadoEn,
      ocurridoEn: pago.ocurridoEn,
      montoCentavos: pago.montoCentavos,
      riel: pago.riel,
      confirmadoPor: pago.confirmadoPor,
    },
  };
}

/** Línea de log de una pasada de avisos. Sin datos de nadie (reglas #4 y #9). */
export function describirAvisos(resumen: ResumenAvisos): string {
  return [
    `intentados=${String(resumen.intentados)}`,
    `entregados=${String(resumen.entregados.length)}`,
    `sinDestino=${String(resumen.sinDestino.length)}`,
    `pospuestos=${String(resumen.pospuestos)}`,
    `reintentar=${String(resumen.reintentar.length)}`,
    `inconsistentes=${String(resumen.inconsistentes.length)}`,
    `pendientes=${String(resumen.pendientes)}`,
  ].join(' ');
}
