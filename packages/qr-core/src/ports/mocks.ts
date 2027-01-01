/**
 * Adaptadores en memoria (`INTEGRATION_MODE=mock`).
 *
 * Sirven para correr el demo sin tocar el banco ni WhatsApp, y para que los
 * tests de contrato tengan un sujeto de referencia: si un caso falla contra el
 * mock, el caso está mal escrito; si falla solo contra el adaptador real, el
 * adaptador está mal.
 *
 * Deliberadamente no simulan pagos por su cuenta: los abonos se cargan a mano
 * con `cargarAbono()`. Un watcher que inventa pagos es exactamente lo que este
 * dominio no puede tener.
 */

import { esExito, exito, fallo, type Resultado } from '../comun/resultado.js';
import type { Cobro, OrigenQr, PropietarioConsumidor, QrEmitido } from '../cobro/cobro.js';
import type { EstadoCobro } from '../cobro/estados.js';
import type { RegistroEvidencia } from '../cobro/maquina-estados.js';
import type { DeteccionDePago } from '../conciliacion/deteccion.js';
import type { AbonoSinConciliar, ResolucionAbono } from '../revision/abono-sin-conciliar.js';
import { aplicarCupo } from '../cupo/ventana.js';
import type { AvisoDeConfirmacion, AvisoPendiente, DesenlaceAviso } from '../avisos/aviso.js';
import type {
  AbonosSinConciliarStore,
  AvisosStore,
  CobroRepository,
  CupoStore,
  ErrorPuerto,
  EvidenceStore,
  MessagingProvider,
  NotificadorConsumidor,
  PaymentWatcher,
  QrProvider,
  ReferenciaMensaje,
  SolicitudQr,
} from './puertos.js';

type Ok<T> = Promise<Resultado<T, ErrorPuerto>>;

/** Prefijo de las referencias que emite `QrProviderEnMemoria` (y por tanto `QrProviderSimulado`). */
const PREFIJO_QR_SIMULADO = 'mock-qr-';

export class QrProviderEnMemoria implements QrProvider {
  private secuencia = 0;
  private readonly anulados = new Set<string>();

  /** El reloj se inyecta para que los tests fijen el instante de emisión. */
  constructor(
    private readonly reloj: () => Date = () => new Date(),
    readonly origen: OrigenQr = 'api-baneco',
  ) {}

  emitir(solicitud: SolicitudQr): Ok<QrEmitido> {
    this.secuencia += 1;
    const referencia = `mock-qr-${String(this.secuencia).padStart(6, '0')}`;
    return Promise.resolve(
      exito({
        qrVersion: solicitud.qrVersion,
        referenciaProveedor: referencia,
        // `ahora`, no `venceEn - 1h`: derivar la emisión del vencimiento
        // ponía el QR emitido en el futuro para vigencias largas, y el rastro
        // de evidencia mostraba un cobro creado después de emitir su QR.
        emitidoEn: this.reloj(),
        venceEn: solicitud.venceEn,
        origen: this.origen,
        imagenRef: null,
        hashImagen: null,
      }),
    );
  }

  anular(referenciaProveedor: string): Ok<void> {
    // Idempotente a propósito: reintentar una anulación es normal.
    this.anulados.add(referenciaProveedor);
    return Promise.resolve(exito(undefined));
  }

  estaAnulado(referencia: string): boolean {
    return this.anulados.has(referencia);
  }
}

/**
 * El QR del demo: **no es de ningún banco**. Emite siempre con origen
 * `simulado`, pida lo que pida la solicitud, para que el dominio lo distinga
 * de un QR real y una detección simulada nunca pueda confirmar uno real (ni al
 * revés). Es el proveedor de los modos `mock` y `simulado` de la composición.
 */
export class QrProviderSimulado implements QrProvider {
  readonly origen = 'simulado' as const;
  private readonly interno: QrProviderEnMemoria;

  constructor(reloj: () => Date = () => new Date()) {
    this.interno = new QrProviderEnMemoria(reloj, 'simulado');
  }

  async emitir(solicitud: SolicitudQr): Ok<QrEmitido> {
    const emitido = await this.interno.emitir({ ...solicitud, origenEsperado: 'simulado' });
    return esExito(emitido) ? exito({ ...emitido.valor, origen: 'simulado' }) : emitido;
  }

  /**
   * Solo anula lo que un simulador emitió (`mock-qr-…`). Una referencia ajena
   * —la de un QR real del banco, por ejemplo— se **rechaza** sin delegar: si
   * este proveedor «anulara con éxito» un QR que no es suyo, el cobro pasaría
   * a `VENCIDO` o `ANULADO` con el QR todavía pagable en el banco (regla de la
   * constancia de anulación). Rechazado y no reintentable: reintentar no lo
   * arregla, y el cobro no cambia de estado.
   */
  anular(referenciaProveedor: string): Ok<void> {
    if (!referenciaProveedor.startsWith(PREFIJO_QR_SIMULADO)) {
      return Promise.resolve(
        fallo({
          tipo: 'RECHAZADO_POR_PROVEEDOR',
          mensaje: 'El proveedor simulado no emitió ese QR y no puede anularlo.',
          reintentable: false,
          codigoProveedor: null,
        }),
      );
    }
    return this.interno.anular(referenciaProveedor);
  }

  estaAnulado(referencia: string): boolean {
    return this.interno.estaAnulado(referencia);
  }
}

export class PaymentWatcherEnMemoria implements PaymentWatcher {
  private readonly porReferencia = new Map<string, DeteccionDePago>();
  private readonly porDia = new Map<string, DeteccionDePago[]>();

  /** Carga un abono a mano. El mock nunca inventa pagos. */
  cargarAbono(referenciaProveedor: string, deteccion: DeteccionDePago): void {
    this.porReferencia.set(referenciaProveedor, deteccion);
    const clave = claveDia(deteccion.ocurridoEn);
    const delDia = this.porDia.get(clave) ?? [];
    delDia.push(deteccion);
    this.porDia.set(clave, delDia);
  }

  consultarCobro(referenciaProveedor: string): Ok<DeteccionDePago | null> {
    return Promise.resolve(exito(this.porReferencia.get(referenciaProveedor) ?? null));
  }

  listarAbonosDelDia(fecha: Date): Ok<readonly DeteccionDePago[]> {
    return Promise.resolve(exito([...(this.porDia.get(claveDia(fecha)) ?? [])]));
  }
}

export type MensajeEnviado = {
  readonly cobroId: string;
  readonly tipo: 'qr' | 'confirmacion';
  readonly referencia: ReferenciaMensaje;
};

export class MessagingProviderEnMemoria implements MessagingProvider {
  private secuencia = 0;
  readonly enviados: MensajeEnviado[] = [];

  enviarQr(cobro: Cobro, _qr: QrEmitido): Ok<ReferenciaMensaje> {
    return Promise.resolve(exito(this.registrar(cobro.id, 'qr')));
  }

  enviarConfirmacion(cobro: Cobro): Ok<ReferenciaMensaje> {
    return Promise.resolve(exito(this.registrar(cobro.id, 'confirmacion')));
  }

  private registrar(cobroId: string, tipo: MensajeEnviado['tipo']): ReferenciaMensaje {
    this.secuencia += 1;
    const referencia = `mock-msg-${String(this.secuencia)}`;
    this.enviados.push({ cobroId, tipo, referencia });
    return referencia;
  }
}

export class CobroRepositoryEnMemoria implements CobroRepository {
  private readonly cobros = new Map<string, Cobro>();
  private readonly deteccionesSembradas = new Map<string, string[]>();

  /**
   * Recibe el almacén de evidencia porque de ahí se derivan las detecciones ya
   * aplicadas — igual que hará el adaptador de Firestore, consultando la
   * evidencia del cobro en vez de llevar una lista paralela.
   */
  constructor(private readonly evidencia?: EvidenceStoreEnMemoria) {}

  obtener(id: string): Ok<Cobro | null> {
    return Promise.resolve(exito(this.cobros.get(id) ?? null));
  }

  /** Solo si no existe. El `Map` hace atómico lo que en Firestore hace `create()`. */
  crear(cobro: Cobro): Ok<void> {
    if (this.cobros.has(cobro.id)) {
      return Promise.resolve(
        fallo({
          tipo: 'CONFLICTO',
          mensaje: `El cobro ${cobro.id} ya existe`,
          reintentable: false,
          codigoProveedor: null,
        }),
      );
    }
    this.cobros.set(cobro.id, cobro);
    return Promise.resolve(exito(undefined));
  }

  guardar(cobro: Cobro, esperado?: Pick<Cobro, 'estado' | 'qrVersion'>): Ok<void> {
    if (esperado !== undefined) {
      // Un cobro que todavía no existe está, a estos efectos, en BORRADOR v0.
      const actual = this.cobros.get(cobro.id);
      if (
        (actual?.estado ?? 'BORRADOR') !== esperado.estado ||
        (actual?.qrVersion ?? 0) !== esperado.qrVersion
      ) {
        return Promise.resolve(
          fallo({
            tipo: 'CONFLICTO',
            mensaje: `El cobro ${cobro.id} cambió mientras se operaba`,
            reintentable: false,
            codigoProveedor: null,
          }),
        );
      }
    }
    this.cobros.set(cobro.id, cobro);
    return Promise.resolve(exito(undefined));
  }

  listarPendientes(cuentaCobro: string): Ok<readonly Cobro[]> {
    const pendientes = [...this.cobros.values()].filter(
      (c) =>
        c.cuentaCobro === cuentaCobro &&
        (c.estado === 'QR_ACTIVO' ||
          c.estado === 'ENVIADO' ||
          c.estado === 'COMPROBANTE_RECIBIDO' ||
          c.estado === 'PAGO_DETECTADO'),
    );
    return Promise.resolve(exito(pendientes));
  }

  listarRecientes(limite: number): Ok<readonly Cobro[]> {
    const recientes = [...this.cobros.values()]
      .sort((a, b) => b.creadoEn.getTime() - a.creadoEn.getTime())
      .slice(0, limite);
    return Promise.resolve(exito(recientes));
  }

  listarPorEstado(estado: EstadoCobro, limite: number): Ok<readonly Cobro[]> {
    return Promise.resolve(
      exito([...this.cobros.values()].filter((c) => c.estado === estado).slice(0, limite)),
    );
  }

  buscarPorReferenciaQr(referenciaProveedor: string): Ok<Cobro | null> {
    const cobro = [...this.cobros.values()].find(
      (c) => c.qrVigente?.referenciaProveedor === referenciaProveedor,
    );
    return Promise.resolve(exito(cobro ?? null));
  }

  listarDeConsumidor(
    propietario: PropietarioConsumidor,
    desde: Date,
    hasta: Date,
    limite: number,
  ): Ok<readonly Cobro[]> {
    const suyos = [...this.cobros.values()]
      .filter(
        (c) =>
          c.consumidor?.consumidorId === propietario.consumidorId &&
          c.cuentaCobro === propietario.cuentaCobro &&
          c.creadoEn.getTime() >= desde.getTime() &&
          c.creadoEn.getTime() < hasta.getTime(),
      )
      .sort((a, b) => b.creadoEn.getTime() - a.creadoEn.getTime())
      .slice(0, limite);
    return Promise.resolve(exito(suyos));
  }

  async deteccionesAplicadas(cobroId: string): Ok<readonly string[]> {
    const sembradas = this.deteccionesSembradas.get(cobroId) ?? [];
    if (this.evidencia === undefined) {
      return exito([...sembradas]);
    }

    const registros = await this.evidencia.listarDeCobro(cobroId);
    if (!registros.ok) {
      return registros;
    }

    // Solo cuentan las detecciones que llegaron a conciliar: una detección que
    // terminó en EN_REVISION no debe bloquear un reintento legítimo.
    const conciliadas = registros.valor
      .filter((r) => r.evento === 'PAGO_CONCILIADO')
      .map((r) => r.datos['idDeduplicacion'])
      .filter((id): id is string => typeof id === 'string');

    return exito([...sembradas, ...conciliadas]);
  }

  /** Siembra una detección previa, para armar escenarios en los tests. */
  registrarDeteccionAplicada(cobroId: string, idDeduplicacion: string): void {
    const previas = this.deteccionesSembradas.get(cobroId) ?? [];
    previas.push(idDeduplicacion);
    this.deteccionesSembradas.set(cobroId, previas);
  }
}

export class EvidenceStoreEnMemoria implements EvidenceStore {
  private readonly registros: RegistroEvidencia[] = [];

  agregar(registro: RegistroEvidencia): Ok<void> {
    // Append y nada más: no hay forma de pisar ni de borrar (regla #8).
    this.registros.push(registro);
    return Promise.resolve(exito(undefined));
  }

  listarDeCobro(cobroId: string): Ok<readonly RegistroEvidencia[]> {
    return Promise.resolve(exito(this.registros.filter((r) => r.cobroId === cobroId)));
  }
}

export class AbonosSinConciliarEnMemoria implements AbonosSinConciliarStore {
  private readonly abonos = new Map<string, AbonoSinConciliar>();

  registrar(abono: AbonoSinConciliar): Ok<boolean> {
    // Si ya existe no se toca: ni se duplica ni se reabre uno cerrado.
    if (this.abonos.has(abono.idDeduplicacion)) {
      return Promise.resolve(exito(false));
    }
    this.abonos.set(abono.idDeduplicacion, abono);
    return Promise.resolve(exito(true));
  }

  listarAbiertos(limite: number): Ok<readonly AbonoSinConciliar[]> {
    return Promise.resolve(
      exito([...this.abonos.values()].filter((a) => a.resolucion === null).slice(0, limite)),
    );
  }

  cerrar(idDeduplicacion: string, resolucion: ResolucionAbono): Ok<AbonoSinConciliar | null> {
    const actual = this.abonos.get(idDeduplicacion);
    if (actual === undefined) {
      return Promise.resolve(exito(null));
    }
    if (actual.resolucion !== null) {
      return Promise.resolve(
        fallo({
          tipo: 'CONFLICTO',
          mensaje: `El abono ${idDeduplicacion} ya estaba cerrado`,
          reintentable: false,
          codigoProveedor: null,
        }),
      );
    }
    const cerrado = { ...actual, resolucion };
    this.abonos.set(idDeduplicacion, cerrado);
    return Promise.resolve(exito(cerrado));
  }
}

function claveDia(fecha: Date): string {
  return fecha.toISOString().slice(0, 10);
}

/**
 * Bandeja de salida de avisos en memoria.
 *
 * Como la real: la clave es el `cobroId`, así que encolar dos veces el mismo
 * cobro no produce dos avisos, y un aviso cerrado no se reabre.
 */
export class AvisosEnMemoria implements AvisosStore {
  private readonly avisos = new Map<string, AvisoPendiente>();

  encolar(aviso: AvisoPendiente): Ok<boolean> {
    if (this.avisos.has(aviso.cobroId)) {
      return Promise.resolve(exito(false));
    }
    this.avisos.set(aviso.cobroId, aviso);
    return Promise.resolve(exito(true));
  }

  listarParaEnviar(ahora: Date, limite: number): Ok<readonly AvisoPendiente[]> {
    const listos = [...this.avisos.values()]
      .filter((a) => a.cerradoEn === null && a.proximoIntentoEn.getTime() <= ahora.getTime())
      .sort((a, b) => a.encoladoEn.getTime() - b.encoladoEn.getTime())
      .slice(0, limite);
    return Promise.resolve(exito(listos));
  }

  cerrar(cobroId: string, desenlace: DesenlaceAviso, cerradoEn: Date): Ok<void> {
    const actual = this.avisos.get(cobroId);
    if (actual !== undefined && actual.cerradoEn === null) {
      this.avisos.set(cobroId, { ...actual, cerradoEn, desenlace });
    }
    return Promise.resolve(exito(undefined));
  }

  registrarFallo(cobroId: string, error: string, proximoIntentoEn: Date): Ok<void> {
    const actual = this.avisos.get(cobroId);
    if (actual !== undefined && actual.cerradoEn === null) {
      this.avisos.set(cobroId, {
        ...actual,
        intentos: actual.intentos + 1,
        ultimoError: error,
        proximoIntentoEn,
      });
    }
    return Promise.resolve(exito(undefined));
  }

  contarPendientes(): Ok<number> {
    return Promise.resolve(exito([...this.avisos.values()].filter((a) => a.cerradoEn === null).length));
  }

  /** Para los tests: cómo quedó un aviso. */
  ver(cobroId: string): AvisoPendiente | undefined {
    return this.avisos.get(cobroId);
  }
}

/** Notificador que no entrega nada: ningún consumidor tiene destino configurado. */
export class NotificadorSinDestinos implements NotificadorConsumidor {
  readonly intentos: AvisoDeConfirmacion[] = [];

  entregar(aviso: AvisoDeConfirmacion): Ok<'ENTREGADO' | 'SIN_DESTINO'> {
    this.intentos.push(aviso);
    return Promise.resolve(exito('SIN_DESTINO'));
  }
}

/** Notificador que entrega todo y guarda lo entregado, para los tests. */
export class NotificadorEnMemoria implements NotificadorConsumidor {
  readonly entregados: AvisoDeConfirmacion[] = [];

  entregar(aviso: AvisoDeConfirmacion): Ok<'ENTREGADO' | 'SIN_DESTINO'> {
    this.entregados.push(aviso);
    return Promise.resolve(exito('ENTREGADO'));
  }
}

/**
 * Cupo por consumidor en memoria. Dos objetos que comparten una instancia
 * comparten el cupo, como dos procesos que comparten el almacén real.
 */
export class CupoEnMemoria implements CupoStore {
  private readonly marcas = new Map<string, readonly number[]>();

  consumir(clave: string, ahora: Date, ventanaMs: number, maximo: number): Ok<boolean> {
    const decision = aplicarCupo(this.marcas.get(clave) ?? [], ahora.getTime(), ventanaMs, maximo);
    if (decision.dentro) {
      this.marcas.set(clave, decision.marcas);
    }
    return Promise.resolve(exito(decision.dentro));
  }
}
