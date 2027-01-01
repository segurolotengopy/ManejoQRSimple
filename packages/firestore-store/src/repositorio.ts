/**
 * `CobroRepository` y `EvidenceStore` sobre Firestore.
 *
 * Es el único paquete que conoce el SDK de Firebase (validado en CI). El
 * dominio ve interfaces; acá viven las colecciones, los `Timestamp` y los
 * códigos de error de Google.
 *
 * Dos garantías que se apoyan en el propio Firestore y no en nuestra
 * disciplina:
 *
 * - **`create()` en vez de `set()`** para la evidencia y el historial de QRs.
 *   `create()` falla si el documento ya existe, así que sobrescribir un
 *   registro de evidencia no es algo que haya que acordarse de no hacer: es
 *   algo que la base rechaza (reglas #6 y #8).
 * - **El id del documento es la clave natural.** Escribir dos veces el mismo
 *   abono es un no-op detectable, no un duplicado (regla #7, docs/05 §2).
 */

import { randomUUID } from 'node:crypto';

import {
  esExito,
  exito,
  fallo,
  type Cobro,
  type CobroRepository,
  type ErrorPuerto,
  type EstadoCobro,
  type EvidenceStore,
  type PropietarioConsumidor,
  type RegistroEvidencia,
  type Resultado,
} from '@mqs/qr-core';
import { Timestamp, type CollectionReference, type Firestore } from 'firebase-admin/firestore';

import {
  cobroADocumento,
  documentoACobro,
  documentoAEvidencia,
  evidenciaADocumento,
  idDeEvidencia,
  qrADocumento,
} from './mapeo.js';

export const COLECCION_COBROS = 'cobros';
export const SUBCOLECCION_QRS = 'qrs';
export const SUBCOLECCION_EVIDENCIA = 'evidencia';

/**
 * Estados en los que el watcher todavía tiene que mirar el cobro.
 * `PAGO_DETECTADO` entra porque un corte antes de conciliar lo dejaría ahí.
 */
export const ESTADOS_PENDIENTES = [
  'QR_ACTIVO',
  'ENVIADO',
  'COMPROBANTE_RECIBIDO',
  'PAGO_DETECTADO',
] as const;

/** Código gRPC de Firestore para "el documento ya existe". */
const YA_EXISTE = 6;

/**
 * Código gRPC del error, si lo trae. `unknown` de verdad: lo que sale de un
 * `catch` puede ser cualquier cosa, y `code` podría no ser ni número ni texto.
 */
function codigoDeError(causa: unknown): number | null {
  if (typeof causa !== 'object' || causa === null || !('code' in causa)) {
    return null;
  }
  const { code } = causa;
  return typeof code === 'number' ? code : null;
}

function comoErrorPuerto(causa: unknown, operacion: string): ErrorPuerto {
  const codigo = codigoDeError(causa);
  // UNAVAILABLE y DEADLINE_EXCEEDED: la próxima pasada del satélite reintenta.
  const esIndisponible = codigo === 14 || codigo === 4;
  return {
    tipo: esIndisponible ? 'INDISPONIBLE' : 'RESPUESTA_INVALIDA',
    mensaje: `Firestore falló en ${operacion}`,
    reintentable: esIndisponible,
    codigoProveedor: codigo === null ? null : String(codigo),
  };
}

function esYaExiste(causa: unknown): boolean {
  return codigoDeError(causa) === YA_EXISTE;
}

export class CobroRepositoryFirestore implements CobroRepository {
  constructor(private readonly db: Firestore) {}

  private get cobros(): CollectionReference {
    return this.db.collection(COLECCION_COBROS);
  }

  async obtener(id: string): Promise<Resultado<Cobro | null, ErrorPuerto>> {
    try {
      const doc = await this.cobros.doc(id).get();
      if (!doc.exists) {
        // Que no exista no es una falla: el contrato del puerto lo exige.
        return exito(null);
      }
      const cobro = documentoACobro(id, doc.data());
      if (!esExito(cobro)) {
        return fallo({
          tipo: 'RESPUESTA_INVALIDA',
          mensaje: `El documento del cobro ${id} no tiene la forma esperada: ${cobro.error.motivo}`,
          reintentable: false,
          codigoProveedor: null,
        });
      }
      return exito(cobro.valor);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'obtener'));
    }
  }

  /**
   * Crea el cobro solo si no existe: `create()` de Firestore, que falla con
   * `ALREADY_EXISTS` si el documento está.
   *
   * Es la reserva del contrato de consumidores (docs/10). `guardar(cobro,
   * { estado: 'BORRADOR', qrVersion: 0 })` no sirve para eso: ahí un cobro
   * inexistente cumple la condición, así que dos pedidos simultáneos con el
   * mismo id pueden ganar los dos. Acá gana uno, y lo decide la base.
   */
  async crear(cobro: Cobro): Promise<Resultado<void, ErrorPuerto>> {
    try {
      const ref = this.cobros.doc(cobro.id);
      await ref.create(cobroADocumento(cobro));
      await this.agregarAlHistorial(ref, cobro);
      return exito(undefined);
    } catch (causa) {
      if (esYaExiste(causa)) {
        return fallo({
          tipo: 'CONFLICTO',
          mensaje: `El cobro ${cobro.id} ya existe`,
          reintentable: false,
          codigoProveedor: String(YA_EXISTE),
        });
      }
      return fallo(comoErrorPuerto(causa, 'crear'));
    }
  }

  /**
   * Guarda el estado del cobro y, si tiene QR vigente, lo agrega al historial.
   *
   * Con `esperado` (estado y versión de QR: el estado solo no distingue el
   * caso ABA, ver el puerto), las **dos** escrituras van en la misma transacción.
   * No es prolijidad: escribir el historial después del commit deja un camino
   * por el que el estado ya está guardado y `guardar()` devuelve error igual,
   * y quien llama —`emitirQr`— concluye que el QR quedó huérfano y lo anula en
   * el banco. El cobro terminaría `QR_ACTIVO` apuntando a un QR muerto, con el
   * pagador sin poder pagar. Atómico, ese camino no existe.
   *
   * El historial sigue siendo append-only (regla #6): se lee antes de escribir
   * y una versión que ya estaba no se pisa, porque volver a guardar el mismo
   * cobro es normal (pasa en cada transición).
   */
  async guardar(
    cobro: Cobro,
    esperado?: Pick<Cobro, 'estado' | 'qrVersion'>,
  ): Promise<Resultado<void, ErrorPuerto>> {
    try {
      const ref = this.cobros.doc(cobro.id);
      if (esperado === undefined) {
        await ref.set(cobroADocumento(cobro));
        await this.agregarAlHistorial(ref, cobro);
        return exito(undefined);
      }

      const qrRef = this.refDelHistorial(ref, cobro);
      // Leer y escribir en una transacción: si otro proceso cambió el cobro
      // en el medio, Firestore reintenta la función y la condición lo ve.
      const escrito = await this.db.runTransaction(async (tx) => {
        const actual = await tx.get(ref);
        // Todas las lecturas antes de cualquier escritura, como exige Firestore.
        const historial = qrRef === null ? null : await tx.get(qrRef);
        const datos = actual.data() as { estado?: unknown; qrVersion?: unknown } | undefined;
        // Un cobro que todavía no existe está, a estos efectos, en BORRADOR v0.
        const estadoActual = actual.exists ? datos?.estado : 'BORRADOR';
        const versionActual = actual.exists ? datos?.qrVersion : 0;
        if (estadoActual !== esperado.estado || versionActual !== esperado.qrVersion) {
          return false;
        }
        tx.set(ref, cobroADocumento(cobro));
        if (qrRef !== null && historial !== null && !historial.exists && cobro.qrVigente !== null) {
          tx.set(qrRef, qrADocumento(cobro.qrVigente));
        }
        return true;
      });
      if (!escrito) {
        return fallo({
          tipo: 'CONFLICTO',
          mensaje: `El cobro ${cobro.id} cambió mientras se operaba`,
          reintentable: false,
          codigoProveedor: null,
        });
      }
      return exito(undefined);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'guardar'));
    }
  }

  /** Dónde va el QR vigente en el historial, o `null` si el cobro no tiene. */
  private refDelHistorial(
    ref: ReturnType<CollectionReference['doc']>,
    cobro: Cobro,
  ): ReturnType<CollectionReference['doc']> | null {
    return cobro.qrVigente === null
      ? null
      : ref.collection(SUBCOLECCION_QRS).doc(String(cobro.qrVigente.qrVersion).padStart(4, '0'));
  }

  /**
   * Agrega el QR vigente al historial append-only (regla #6).
   *
   * `create()`: una versión que ya existía se ignora en silencio, porque
   * volver a guardar el mismo cobro es normal (pasa en cada transición).
   */
  private async agregarAlHistorial(
    ref: ReturnType<CollectionReference['doc']>,
    cobro: Cobro,
  ): Promise<void> {
    const qrRef = this.refDelHistorial(ref, cobro);
    if (qrRef === null || cobro.qrVigente === null) {
      return;
    }
    try {
      await qrRef.create(qrADocumento(cobro.qrVigente));
    } catch (causa) {
      if (!esYaExiste(causa)) {
        throw causa;
      }
    }
  }

  async listarPendientes(cuentaCobro: string): Promise<Resultado<readonly Cobro[], ErrorPuerto>> {
    try {
      const snapshot = await this.cobros
        .where('cuentaCobro', '==', cuentaCobro)
        .where('estado', 'in', [...ESTADOS_PENDIENTES])
        .get();
      return this.mapear(snapshot.docs);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'listarPendientes'));
    }
  }

  /** Los más recientes, en cualquier estado: es lo que la consola muestra. */
  async listarRecientes(limite: number): Promise<Resultado<readonly Cobro[], ErrorPuerto>> {
    try {
      const snapshot = await this.cobros.orderBy('creadoEn', 'desc').limit(limite).get();
      return this.mapear(snapshot.docs);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'listarRecientes'));
    }
  }

  /** Cobros en un estado dado. Índice de un solo campo: no hace falta declararlo. */
  async listarPorEstado(estado: EstadoCobro, limite: number): Promise<Resultado<readonly Cobro[], ErrorPuerto>> {
    try {
      const snapshot = await this.cobros.where('estado', '==', estado).limit(limite).get();
      return this.mapear(snapshot.docs);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'listarPorEstado'));
    }
  }

  /**
   * El cobro cuyo QR vigente tiene esta referencia. Firestore indexa solo los
   * campos anidados, así que no hace falta un índice compuesto.
   */
  async buscarPorReferenciaQr(referenciaProveedor: string): Promise<Resultado<Cobro | null, ErrorPuerto>> {
    try {
      const snapshot = await this.cobros
        .where('qrVigente.referenciaProveedor', '==', referenciaProveedor)
        .limit(2)
        .get();
      const cobros = this.mapear(snapshot.docs);
      if (!esExito(cobros)) {
        return cobros;
      }
      if (cobros.valor.length > 1) {
        // Dos cobros con el mismo QR vigente: no se elige uno al azar para
        // conciliarle un pago. Se corta y lo mira una persona.
        return fallo({
          tipo: 'RESPUESTA_INVALIDA',
          mensaje: `Más de un cobro tiene el QR vigente ${referenciaProveedor}`,
          reintentable: false,
          codigoProveedor: null,
        });
      }
      return exito(cobros.valor[0] ?? null);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'buscarPorReferenciaQr'));
    }
  }

  /**
   * Los cobros de un consumidor, en su cuenta, creados en `[desde, hasta)`, del
   * más nuevo al más viejo.
   */
  async listarDeConsumidor(
    propietario: PropietarioConsumidor,
    desde: Date,
    hasta: Date,
    limite: number,
  ): Promise<Resultado<readonly Cobro[], ErrorPuerto>> {
    try {
      const snapshot = await this.cobros
        .where('consumidor.consumidorId', '==', propietario.consumidorId)
        .where('cuentaCobro', '==', propietario.cuentaCobro)
        .where('creadoEn', '>=', Timestamp.fromDate(desde))
        .where('creadoEn', '<', Timestamp.fromDate(hasta))
        .orderBy('creadoEn', 'desc')
        .limit(limite)
        .get();
      return this.mapear(snapshot.docs);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'listarDeConsumidor'));
    }
  }

  /** Convierte documentos a cobros, cortando ante el primero corrupto. */
  private mapear(
    docs: readonly { id: string; data: () => unknown }[],
  ): Resultado<readonly Cobro[], ErrorPuerto> {
    const cobros: Cobro[] = [];
    for (const doc of docs) {
      const cobro = documentoACobro(doc.id, doc.data());
      if (!esExito(cobro)) {
        // Un documento corrupto no se saltea en silencio: si el watcher
        // ignorara un cobro pendiente, nadie se enteraría de que dejó de
        // mirarlo.
        return fallo({
          tipo: 'RESPUESTA_INVALIDA',
          mensaje: `El cobro ${doc.id} no tiene la forma esperada: ${cobro.error.motivo}`,
          reintentable: false,
          codigoProveedor: null,
        });
      }
      cobros.push(cobro.valor);
    }
    return exito(cobros);
  }

  /**
   * Detecciones ya conciliadas, derivadas de la evidencia (regla #7).
   *
   * No hay una lista paralela que mantener sincronizada: la evidencia ya
   * registró el `idDeduplicacion` de cada abono que llegó a conciliar.
   */
  async deteccionesAplicadas(cobroId: string): Promise<Resultado<readonly string[], ErrorPuerto>> {
    try {
      const snapshot = await this.cobros
        .doc(cobroId)
        .collection(SUBCOLECCION_EVIDENCIA)
        .where('evento', '==', 'PAGO_CONCILIADO')
        .get();

      const claves = snapshot.docs
        .map((d) => (d.data() as { datos?: Record<string, unknown> }).datos?.['idDeduplicacion'])
        .filter((v): v is string => typeof v === 'string');

      return exito(claves);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'deteccionesAplicadas'));
    }
  }
}

export class EvidenceStoreFirestore implements EvidenceStore {
  constructor(private readonly db: Firestore) {}

  /**
   * Agrega un registro. `create()` con un id único: append y nada más.
   *
   * La interfaz no declara `actualizar` ni `borrar`, y esta implementación
   * tampoco los podría ofrecer sin cambiar el puerto (regla #8).
   */
  async agregar(registro: RegistroEvidencia): Promise<Resultado<void, ErrorPuerto>> {
    try {
      const id = idDeEvidencia(registro, randomUUID());
      await this.db
        .collection(COLECCION_COBROS)
        .doc(registro.cobroId)
        .collection(SUBCOLECCION_EVIDENCIA)
        .doc(id)
        .create(evidenciaADocumento(registro));
      return exito(undefined);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'agregar evidencia'));
    }
  }

  async listarDeCobro(
    cobroId: string,
  ): Promise<Resultado<readonly RegistroEvidencia[], ErrorPuerto>> {
    try {
      // Los ids empiezan con el ISO del timestamp, así que ordenar por id
      // devuelve la cronología sin necesitar un índice compuesto.
      const snapshot = await this.db
        .collection(COLECCION_COBROS)
        .doc(cobroId)
        .collection(SUBCOLECCION_EVIDENCIA)
        .orderBy('__name__')
        .get();

      const registros: RegistroEvidencia[] = [];
      for (const doc of snapshot.docs) {
        const registro = documentoAEvidencia(doc.id, doc.data());
        if (!esExito(registro)) {
          return fallo({
            tipo: 'RESPUESTA_INVALIDA',
            mensaje: `El registro de evidencia ${doc.id} no tiene la forma esperada: ${registro.error.motivo}`,
            reintentable: false,
            codigoProveedor: null,
          });
        }
        registros.push(registro.valor);
      }
      return exito(registros);
    } catch (causa) {
      return fallo(comoErrorPuerto(causa, 'listar evidencia'));
    }
  }
}
