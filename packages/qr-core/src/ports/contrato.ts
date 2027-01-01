/**
 * Tests de contrato de los puertos (ADR-002).
 *
 * Son los mismos casos para el mock, para `baneco-gateway` y para
 * `yape-scraper`: si un adaptador los pasa, el dominio no nota la diferencia.
 * Ese era el propósito declarado de ADR-002 y acá se hace ejecutable.
 *
 * Los casos son **datos**, no un `describe` de vitest: así `qr-core` sigue sin
 * importar nada (ni siquiera el runner de tests) y cada paquete los corre con
 * su propio runner. Las aserciones son `throw` a secas por el mismo motivo.
 */

import type { Cobro } from '../cobro/cobro.js';
import { centavos } from '../comun/dinero.js';
import { esExito, type Resultado } from '../comun/resultado.js';
import type { AbonoSinConciliar } from '../revision/abono-sin-conciliar.js';
import { encolarAviso } from '../avisos/aviso.js';
import type {
  AbonosSinConciliarStore,
  AvisosStore,
  CobroRepository,
  CupoStore,
  ErrorPuerto,
  EvidenceStore,
  PaymentWatcher,
  QrProvider,
  SolicitudQr,
} from './puertos.js';

export type CasoDeContrato<T> = {
  readonly nombre: string;
  readonly ejecutar: (sujeto: T) => Promise<void>;
};

function afirmar(condicion: boolean, mensaje: string): void {
  if (!condicion) {
    throw new Error(`contrato incumplido: ${mensaje}`);
  }
}

function exigirExito<T>(r: Resultado<T, ErrorPuerto>, contexto: string): T {
  if (!esExito(r)) {
    throw new Error(`contrato incumplido: ${contexto} falló con ${r.error.tipo}`);
  }
  return r.valor;
}

export const CASOS_QR_PROVIDER: ReadonlyArray<CasoDeContrato<QrProvider>> = [
  {
    nombre: 'emite un QR con la versión pedida y vencimiento posterior a la emisión',
    ejecutar: async (proveedor) => {
      const solicitud = solicitudDeEjemplo();
      const qr = exigirExito(await proveedor.emitir(solicitud), 'emitir');

      afirmar(qr.qrVersion === solicitud.qrVersion, 'la versión del QR debe ser la solicitada');
      afirmar(
        qr.venceEn.getTime() > qr.emitidoEn.getTime(),
        'todo QR vence después de emitirse (regla #6)',
      );
      afirmar(qr.referenciaProveedor.length > 0, 'el QR debe traer referencia del proveedor');
    },
  },
  {
    nombre: 'el QR emitido lleva el origen que declara el proveedor',
    ejecutar: async (proveedor) => {
      // Aunque la solicitud pida otro origen, manda el del adaptador: es fijo
      // por riel y es lo que la constancia de anulación compara.
      const otro = proveedor.origen === 'carga-manual' ? 'consola-asistida' : 'carga-manual';
      const qr = exigirExito(
        await proveedor.emitir({ ...solicitudDeEjemplo(), origenEsperado: otro }),
        'emitir',
      );
      afirmar(qr.origen === proveedor.origen, 'el origen del QR es el que declara el proveedor');
    },
  },
  {
    nombre: 'anular dos veces el mismo QR es idempotente',
    ejecutar: async (proveedor) => {
      const qr = exigirExito(await proveedor.emitir(solicitudDeEjemplo()), 'emitir');
      exigirExito(await proveedor.anular(qr.referenciaProveedor), 'primera anulación');
      // La segunda no puede romper: los reintentos son normales en la red.
      exigirExito(await proveedor.anular(qr.referenciaProveedor), 'segunda anulación');
    },
  },
];

export const CASOS_PAYMENT_WATCHER: ReadonlyArray<CasoDeContrato<PaymentWatcher>> = [
  {
    nombre: 'una referencia desconocida devuelve null, no un error',
    ejecutar: async (watcher) => {
      const r = await watcher.consultarCobro('referencia-que-no-existe');
      const deteccion = exigirExito(r, 'consultarCobro');
      afirmar(deteccion === null, '"todavía no hay abono" no es una falla del adaptador');
    },
  },
  {
    nombre: 'listar los abonos de un día devuelve una colección',
    ejecutar: async (watcher) => {
      const abonos = exigirExito(
        await watcher.listarAbonosDelDia(new Date('2026-08-27T00:00:00.000Z')),
        'listarAbonosDelDia',
      );
      afirmar(Array.isArray(abonos), 'debe devolver una colección, aunque esté vacía');
    },
  },
  {
    nombre: 'la clave de deduplicación de un abono es estable entre consultas',
    ejecutar: async (watcher) => {
      const fecha = new Date('2026-08-27T00:00:00.000Z');
      const primera = exigirExito(await watcher.listarAbonosDelDia(fecha), 'primera lectura');
      const segunda = exigirExito(await watcher.listarAbonosDelDia(fecha), 'segunda lectura');

      afirmar(primera.length === segunda.length, 'dos lecturas del mismo día deben coincidir');
      primera.forEach((abono, i) => {
        const otro = segunda[i];
        afirmar(otro !== undefined, 'las lecturas deben alinearse');
        afirmar(
          otro !== undefined && abono.idDeduplicacion === otro.idDeduplicacion,
          'la misma pasada dos veces no puede producir dos confirmaciones (regla #7)',
        );
        afirmar(abono.idDeduplicacion.length > 0, 'toda detección necesita clave de deduplicación');
      });
    },
  },
];

export const CASOS_EVIDENCE_STORE: ReadonlyArray<CasoDeContrato<EvidenceStore>> = [
  {
    nombre: 'la evidencia es append-only: agregar no pisa lo anterior',
    ejecutar: async (store) => {
      const base = {
        cobroId: 'cobro-contrato',
        desde: 'BORRADOR',
        hacia: 'QR_ACTIVO',
        evento: 'QR_EMITIDO',
        origen: 'sistema',
        datos: {},
      } as const;

      exigirExito(
        await store.agregar({ ...base, registradoEn: new Date('2026-08-27T12:00:00.000Z') }),
        'primer registro',
      );
      exigirExito(
        await store.agregar({ ...base, registradoEn: new Date('2026-08-27T12:01:00.000Z') }),
        'segundo registro',
      );

      const registros = exigirExito(await store.listarDeCobro('cobro-contrato'), 'listar');
      afirmar(registros.length === 2, 'los dos registros deben coexistir, no reemplazarse');
    },
  },
];

export const CASOS_COBRO_REPOSITORY: ReadonlyArray<CasoDeContrato<CobroRepository>> = [
  {
    nombre: 'un id desconocido devuelve null, no un error',
    ejecutar: async (repo) => {
      const cobro = exigirExito(await repo.obtener('no-existe'), 'obtener');
      afirmar(cobro === null, 'un cobro inexistente no es una falla');
    },
  },
  {
    nombre: 'una referencia de QR desconocida devuelve null, no un error',
    ejecutar: async (repo) => {
      const cobro = exigirExito(await repo.buscarPorReferenciaQr('qr-inexistente'), 'buscar');
      afirmar(cobro === null, 'un QR que no es de nadie no es una falla: es un huérfano');
    },
  },
  {
    nombre: 'una escritura sobre un estado viejo falla con CONFLICTO y no pisa el actual',
    ejecutar: async (repo) => {
      const cobro = cobroDeContrato();
      exigirExito(await repo.guardar(cobro), 'guardado inicial');

      // Alguien leyó el cobro cuando estaba en QR_ACTIVO; hoy está en ENVIADO.
      const viejo = await repo.guardar(
        { ...cobro, estado: 'ANULADO' },
        { estado: 'QR_ACTIVO', qrVersion: cobro.qrVersion },
      );
      afirmar(!esExito(viejo) && viejo.error.tipo === 'CONFLICTO', 'debe rechazar con CONFLICTO');
      const actual = exigirExito(await repo.obtener(cobro.id), 'releer');
      afirmar(actual?.estado === 'ENVIADO', 'el estado guardado no debe cambiar');

      exigirExito(
        await repo.guardar({ ...cobro, estado: 'ANULADO' }, { estado: 'ENVIADO', qrVersion: cobro.qrVersion }),
        'con el estado correcto',
      );
    },
  },
  {
    nombre: 'una escritura sobre una versión de QR vieja falla con CONFLICTO aunque el estado coincida',
    ejecutar: async (repo) => {
      // Caso ABA: ENVIADO v1 → vencido → renovado → ENVIADO v2. Comparar solo el
      // estado dejaría que la copia v1 pisara el QR v2 (reglas #6 y #7).
      const cobro = { ...cobroDeContrato(), id: 'contrato-version-vieja', qrVersion: 2 };
      exigirExito(await repo.guardar(cobro), 'guardado inicial');

      const viejo = await repo.guardar(
        { ...cobro, qrVersion: 1, concepto: 'Copia vieja' },
        { estado: 'ENVIADO', qrVersion: 1 },
      );
      afirmar(!esExito(viejo) && viejo.error.tipo === 'CONFLICTO', 'debe rechazar con CONFLICTO');
      const actual = exigirExito(await repo.obtener(cobro.id), 'releer');
      afirmar(
        actual?.qrVersion === 2 && actual.concepto === cobro.concepto,
        'lo guardado no debe cambiar',
      );

      exigirExito(
        await repo.guardar({ ...cobro, estado: 'ANULADO' }, { estado: 'ENVIADO', qrVersion: 2 }),
        'con la versión correcta',
      );
    },
  },
  {
    nombre: 'un cobro inexistente cuenta como BORRADOR con versión 0',
    ejecutar: async (repo) => {
      const cobro = { ...cobroDeContrato(), id: 'contrato-inexistente', estado: 'BORRADOR' as const };
      exigirExito(await repo.guardar(cobro, { estado: 'BORRADOR', qrVersion: 0 }), 'guardar sin existir');
      const guardado = exigirExito(await repo.obtener(cobro.id), 'releer');
      afirmar(guardado?.estado === 'BORRADOR', 'tiene que haber quedado guardado');
    },
  },
  {
    nombre: 'crear gana una sola vez: el segundo intento con el mismo id falla con CONFLICTO',
    ejecutar: async (repo) => {
      const cobro = { ...cobroDeContrato(), id: 'contrato-crear-una-vez', estado: 'BORRADOR' as const };
      exigirExito(await repo.crear(cobro), 'primera creación');

      const segunda = await repo.crear({ ...cobro, concepto: 'Otro concepto' });
      afirmar(
        !esExito(segunda) && segunda.error.tipo === 'CONFLICTO',
        'sin esto, dos pedidos iguales emitirían dos QRs (regla #7)',
      );
      const guardado = exigirExito(await repo.obtener(cobro.id), 'releer');
      afirmar(guardado?.concepto === cobro.concepto, 'el intento perdedor no pisa lo guardado');
    },
  },
  {
    nombre: 'listar los cobros de un consumidor respeta el rango y no incluye los de otros',
    ejecutar: async (repo) => {
      const base = { ...cobroDeContrato(), telefonoCliente: null };
      const dia = 86_400_000;
      const dentro = new Date(INSTANTE_DE_CONTRATO.getTime());
      const fuera = new Date(INSTANTE_DE_CONTRATO.getTime() - 10 * dia);
      exigirExito(
        await repo.guardar({
          ...base,
          id: 'contrato-rango-dentro',
          creadoEn: dentro,
          consumidor: { consumidorId: 'consumidor-rango', referenciaExterna: 'r-dentro' },
        }),
        'guardar dentro',
      );
      exigirExito(
        await repo.guardar({
          ...base,
          id: 'contrato-rango-fuera',
          creadoEn: fuera,
          consumidor: { consumidorId: 'consumidor-rango', referenciaExterna: 'r-fuera' },
        }),
        'guardar fuera',
      );
      exigirExito(
        await repo.guardar({
          ...base,
          id: 'contrato-rango-ajeno',
          creadoEn: dentro,
          consumidor: { consumidorId: 'otro-consumidor', referenciaExterna: 'r-ajeno' },
        }),
        'guardar ajeno',
      );

      const listado = exigirExito(
        await repo.listarDeConsumidor(
          { consumidorId: 'consumidor-rango', cuentaCobro: 'cuenta-a' },
          new Date(INSTANTE_DE_CONTRATO.getTime() - dia),
          new Date(INSTANTE_DE_CONTRATO.getTime() + dia),
          10,
        ),
        'listar',
      );
      afirmar(listado.length === 1, 'solo el que cae en el rango, y solo del consumidor que pregunta');
      afirmar(listado[0]?.id === 'contrato-rango-dentro', 'y tiene que ser ese');
    },
  },
  {
    nombre: 'listarDeConsumidor no devuelve los del mismo consumidor en otra cuenta',
    ejecutar: async (repo) => {
      const base = { ...cobroDeContrato(), telefonoCliente: null };
      const consumidor = { consumidorId: 'consumidor-cuentas', referenciaExterna: 'r-cuenta' };
      exigirExito(
        await repo.guardar({ ...base, id: 'contrato-cuenta-a', cuentaCobro: 'cuenta-a', consumidor }),
        'guardar en la cuenta a',
      );
      exigirExito(
        await repo.guardar({
          ...base,
          id: 'contrato-cuenta-b',
          cuentaCobro: 'cuenta-b',
          consumidor: { ...consumidor, referenciaExterna: 'r-cuenta-b' },
        }),
        'guardar en la cuenta b',
      );

      const desde = new Date(INSTANTE_DE_CONTRATO.getTime() - 86_400_000);
      const hasta = new Date(INSTANTE_DE_CONTRATO.getTime() + 86_400_000);
      const deA = exigirExito(
        await repo.listarDeConsumidor({ consumidorId: 'consumidor-cuentas', cuentaCobro: 'cuenta-a' }, desde, hasta, 10),
        'listar la cuenta a',
      );
      afirmar(
        deA.length === 1 && deA[0]?.id === 'contrato-cuenta-a',
        'un consumidor solo ve los cobros de su cuenta, aunque el id de consumidor coincida',
      );
    },
  },
  {
    nombre: 'listarPendientes solo devuelve los de la cuenta pedida',
    ejecutar: async (repo) => {
      const base = cobroDeContrato();
      exigirExito(
        await repo.guardar({ ...base, id: 'contrato-pendiente-a', cuentaCobro: 'cuenta-a', estado: 'ENVIADO' }),
        'guardar en la cuenta a',
      );
      exigirExito(
        await repo.guardar({ ...base, id: 'contrato-pendiente-b', cuentaCobro: 'cuenta-b', estado: 'ENVIADO' }),
        'guardar en la cuenta b',
      );

      const deA = exigirExito(await repo.listarPendientes('cuenta-a'), 'listar la cuenta a');
      afirmar(
        deA.length === 1 && deA[0]?.id === 'contrato-pendiente-a',
        'el watcher de una cuenta no puede mirar los QRs de otra',
      );
    },
  },
  {
    nombre: 'listarPendientes incluye los que quedaron con el pago detectado sin conciliar',
    ejecutar: async (repo) => {
      const base = cobroDeContrato();
      exigirExito(
        await repo.guardar({ ...base, id: 'contrato-a-medias', cuentaCobro: 'cuenta-m', estado: 'PAGO_DETECTADO' }),
        'guardar a medias',
      );
      exigirExito(
        await repo.guardar({ ...base, id: 'contrato-cerrado', cuentaCobro: 'cuenta-m', estado: 'CONFIRMADO' }),
        'guardar confirmado',
      );

      const pendientes = exigirExito(await repo.listarPendientes('cuenta-m'), 'listar pendientes');
      afirmar(
        pendientes.length === 1 && pendientes[0]?.id === 'contrato-a-medias',
        'un pago detectado sin conciliar se sigue mirando; un confirmado no',
      );
    },
  },
  {
    nombre: 'listar por estado devuelve solo los cobros de ese estado',
    ejecutar: async (repo) => {
      const base = cobroDeContrato();
      exigirExito(await repo.guardar({ ...base, id: 'contrato-revision', estado: 'EN_REVISION' }), 'guardar');
      exigirExito(await repo.guardar({ ...base, id: 'contrato-enviado', estado: 'ENVIADO' }), 'guardar');

      const enRevision = exigirExito(await repo.listarPorEstado('EN_REVISION', 10), 'listar');
      afirmar(
        enRevision.length === 1 && enRevision[0]?.id === 'contrato-revision',
        'la cola de revisión no puede mezclar otros estados',
      );
    },
  },
];

function cobroDeContrato(): Cobro {
  return {
    id: 'cobro-contrato-conflicto',
    proveedor: 'baneco',
    cuentaCobro: 'cuenta-a',
    estado: 'ENVIADO',
    montoCentavos: 12_345 as Cobro['montoCentavos'],
    moneda: 'BOB',
    qrVersion: 0,
    qrVigente: null,
    creadoEn: INSTANTE_DE_CONTRATO,
    telefonoCliente: '+59171234567',
    concepto: 'Caso de contrato',
    consumidor: null,
  };
}

/**
 * El "ahora" de los casos de contrato. Quien corre los casos contra un
 * proveedor con reloj inyectable le pasa este instante: con el reloj real, la
 * solicitud de ejemplo —que vence en una fecha fija— terminaría emitida
 * después de su vencimiento en cuanto pase esa fecha.
 */
export const CASOS_ABONOS_SIN_CONCILIAR: ReadonlyArray<CasoDeContrato<AbonosSinConciliarStore>> = [
  {
    nombre: 'registrar dos veces el mismo abono deja un solo caso abierto',
    ejecutar: async (store) => {
      const abono = abonoSinConciliarDeEjemplo('baneco:qr-contrato-1:tx-1');
      const primero = exigirExito(await store.registrar(abono), 'primer registro');
      const segundo = exigirExito(await store.registrar(abono), 'segundo registro');
      afirmar(primero && !segundo, 'registrar informa si el abono es nuevo: true la primera vez, false después');
      const abiertos = exigirExito(await store.listarAbiertos(10), 'listar');
      afirmar(abiertos.length === 1, 'el mismo abono no se duplica (regla #7)');
    },
  },
  {
    nombre: 'los datos vuelven tal cual se guardaron',
    ejecutar: async (store) => {
      const abono = abonoSinConciliarDeEjemplo('baneco:qr-contrato-2:tx-1');
      exigirExito(await store.registrar(abono), 'registrar');
      const [leido] = exigirExito(await store.listarAbiertos(10), 'listar');
      afirmar(leido !== undefined, 'el abono registrado debe listarse');
      afirmar(leido?.montoCentavos === abono.montoCentavos, 'el monto no cambia');
      afirmar(leido?.ocurridoEn.getTime() === abono.ocurridoEn.getTime(), 'el instante del pago no cambia');
      afirmar(leido?.registradoEn.getTime() === abono.registradoEn.getTime(), 'el instante del registro no cambia');
      afirmar(leido?.motivo === 'HUERFANO' && leido.cobroId === null, 'motivo y cobro se conservan');
      afirmar(leido?.resolucion === null, 'un abono recién registrado está abierto');
    },
  },
  {
    nombre: 'registrar un abono conserva su cuenta',
    ejecutar: async (store) => {
      const abono = { ...abonoSinConciliarDeEjemplo('baneco:qr-contrato-cuenta:tx-1'), cuentaCobro: 'cuenta-b' };
      exigirExito(await store.registrar(abono), 'registrar');
      const [leido] = exigirExito(await store.listarAbiertos(10), 'listar');
      afirmar(leido?.cuentaCobro === 'cuenta-b', 'el abono guarda la cuenta en la que cayó el pago');
    },
  },
  {
    nombre: 'cerrar lo saca de los abiertos, y registrarlo de nuevo no lo reabre',
    ejecutar: async (store) => {
      const abono = abonoSinConciliarDeEjemplo('baneco:qr-contrato-3:tx-1');
      exigirExito(await store.registrar(abono), 'registrar');
      const cerrado = exigirExito(
        await store.cerrar(abono.idDeduplicacion, { motivo: 'Devuelto al pagador', resueltoEn: INSTANTE_DE_CONTRATO }),
        'cerrar',
      );
      afirmar(cerrado?.resolucion?.motivo === 'Devuelto al pagador', 'cerrar devuelve el abono con su resolución');
      // El cierre del día se repite (el satélite reinició): no puede reabrirlo.
      const denuevo = exigirExito(await store.registrar(abono), 'registrar de nuevo');
      afirmar(!denuevo, 'un abono ya cerrado no cuenta como nuevo');
      const abiertos = exigirExito(await store.listarAbiertos(10), 'listar');
      afirmar(abiertos.length === 0, 'un abono cerrado no vuelve a la cola');
    },
  },
  {
    nombre: 'una resolución no se pisa con otra',
    ejecutar: async (store) => {
      const abono = abonoSinConciliarDeEjemplo('baneco:qr-contrato-4:tx-1');
      exigirExito(await store.registrar(abono), 'registrar');
      const resolucion = { motivo: 'Primera resolución', resueltoEn: INSTANTE_DE_CONTRATO };
      exigirExito(await store.cerrar(abono.idDeduplicacion, resolucion), 'primer cierre');
      const segundo = await store.cerrar(abono.idDeduplicacion, { ...resolucion, motivo: 'Segunda resolución' });
      afirmar(!esExito(segundo) && segundo.error.tipo === 'CONFLICTO', 'el segundo cierre debe fallar con CONFLICTO');
    },
  },
  {
    nombre: 'cerrar un abono que no existe devuelve null, no un error',
    ejecutar: async (store) => {
      const r = exigirExito(
        await store.cerrar('baneco:qr-inexistente:tx-0', { motivo: 'No existe', resueltoEn: INSTANTE_DE_CONTRATO }),
        'cerrar inexistente',
      );
      afirmar(r === null, 'lo desconocido es null');
    },
  },
];


export const CASOS_AVISOS: ReadonlyArray<CasoDeContrato<AvisosStore>> = [
  {
    nombre: 'encolar dos veces el mismo cobro deja un solo aviso',
    ejecutar: async (store) => {
      const aviso = encolarAviso('contrato-aviso-1', 'novuchat', INSTANTE_DE_CONTRATO);
      const primero = exigirExito(await store.encolar(aviso), 'primer encolado');
      const segundo = exigirExito(await store.encolar(aviso), 'segundo encolado');
      afirmar(primero && !segundo, 'encolar informa si el aviso es nuevo');

      const listos = exigirExito(
        await store.listarParaEnviar(INSTANTE_DE_CONTRATO, 10),
        'listar',
      );
      afirmar(
        listos.filter((a) => a.cobroId === aviso.cobroId).length === 1,
        'una confirmación reintentada no produce dos avisos al consumidor',
      );
    },
  },
  {
    nombre: 'un aviso con su espera sin vencer no sale a entregar',
    ejecutar: async (store) => {
      const aviso = encolarAviso('contrato-aviso-espera', 'novuchat', INSTANTE_DE_CONTRATO);
      exigirExito(await store.encolar(aviso), 'encolar');
      exigirExito(
        await store.registrarFallo(
          aviso.cobroId,
          'INDISPONIBLE',
          new Date(INSTANTE_DE_CONTRATO.getTime() + 3_600_000),
        ),
        'registrar el fallo',
      );

      const enseguida = exigirExito(
        await store.listarParaEnviar(INSTANTE_DE_CONTRATO, 10),
        'listar enseguida',
      );
      afirmar(
        !enseguida.some((a) => a.cobroId === aviso.cobroId),
        'sin esto, un consumidor caído recibiría un intento por pasada',
      );

      const despues = exigirExito(
        await store.listarParaEnviar(new Date(INSTANTE_DE_CONTRATO.getTime() + 3_600_001), 10),
        'listar después',
      );
      const vuelto = despues.find((a) => a.cobroId === aviso.cobroId);
      afirmar(vuelto !== undefined, 'pasada la espera, vuelve a la cola');
      afirmar(vuelto?.intentos === 1, 'el intento fallido quedó contado');
      afirmar(vuelto?.ultimoError === 'INDISPONIBLE', 'y con su motivo');
    },
  },
  {
    nombre: 'un aviso cerrado no vuelve a la cola ni se reabre',
    ejecutar: async (store) => {
      const aviso = encolarAviso('contrato-aviso-cerrado', 'novuchat', INSTANTE_DE_CONTRATO);
      exigirExito(await store.encolar(aviso), 'encolar');
      exigirExito(await store.cerrar(aviso.cobroId, 'ENTREGADO', INSTANTE_DE_CONTRATO), 'cerrar');

      const listos = exigirExito(
        await store.listarParaEnviar(new Date(INSTANTE_DE_CONTRATO.getTime() + 86_400_000), 10),
        'listar',
      );
      afirmar(
        !listos.some((a) => a.cobroId === aviso.cobroId),
        'entregar dos veces el mismo aviso es cobrarle dos veces al cliente del consumidor',
      );

      // El satélite reinició y la confirmación se volvió a aplicar.
      const denuevo = exigirExito(await store.encolar(aviso), 'encolar de nuevo');
      afirmar(!denuevo, 'un aviso ya entregado no se reabre');
    },
  },
  {
    nombre: 'contar pendientes no cuenta los cerrados',
    ejecutar: async (store) => {
      const abierto = encolarAviso('contrato-aviso-abierto', 'novuchat', INSTANTE_DE_CONTRATO);
      const cerrado = encolarAviso('contrato-aviso-ya-esta', 'novuchat', INSTANTE_DE_CONTRATO);
      exigirExito(await store.encolar(abierto), 'encolar abierto');
      exigirExito(await store.encolar(cerrado), 'encolar cerrado');
      exigirExito(await store.cerrar(cerrado.cobroId, 'ENTREGADO', INSTANTE_DE_CONTRATO), 'cerrar');

      const pendientes = exigirExito(await store.contarPendientes(), 'contar');
      afirmar(pendientes >= 1, 'el abierto tiene que contarse');
    },
  },
];

function abonoSinConciliarDeEjemplo(idDeduplicacion: string): AbonoSinConciliar {
  const monto = centavos(1_500);
  if (!esExito(monto)) {
    throw new Error('monto de ejemplo inválido');
  }
  return {
    idDeduplicacion,
    motivo: 'HUERFANO',
    cobroId: null,
    montoCentavos: monto.valor,
    ocurridoEn: new Date(INSTANTE_DE_CONTRATO.getTime() - 3_600_000),
    origen: 'watcher-baneco',
    cuentaCobro: 'cuenta-a',
    registradoEn: INSTANTE_DE_CONTRATO,
    resolucion: null,
  };
}

export const CASOS_CUPO: ReadonlyArray<CasoDeContrato<CupoStore>> = [
  {
    nombre: 'admite exactamente el máximo y rechaza el siguiente',
    ejecutar: async (store) => {
      const clave = 'contrato-cupo-maximo';
      for (let i = 0; i < 3; i += 1) {
        const dentro = exigirExito(
          await store.consumir(clave, new Date(INSTANTE_DE_CONTRATO.getTime() + i), 3_600_000, 3),
          'consumir',
        );
        afirmar(dentro, `el pedido ${String(i + 1)} de 3 tiene que entrar`);
      }
      const cuarto = exigirExito(
        await store.consumir(clave, new Date(INSTANTE_DE_CONTRATO.getTime() + 10), 3_600_000, 3),
        'consumir el cuarto',
      );
      afirmar(!cuarto, 'el pedido por encima del máximo tiene que rechazarse');
    },
  },
  {
    nombre: 'los rechazados no extienden el castigo: al vencer la primera marca vuelve a entrar',
    ejecutar: async (store) => {
      const clave = 'contrato-cupo-castigo';
      const t0 = INSTANTE_DE_CONTRATO.getTime();
      const ventana = 1_000;
      exigirExito(await store.consumir(clave, new Date(t0), ventana, 2), 'primero');
      exigirExito(await store.consumir(clave, new Date(t0 + 100), ventana, 2), 'segundo');
      // Insistir en bucle mientras está agotado no puede anotar nada.
      for (let i = 0; i < 5; i += 1) {
        const rechazado = exigirExito(
          await store.consumir(clave, new Date(t0 + 200 + i), ventana, 2),
          'insistir',
        );
        afirmar(!rechazado, 'agotado, el pedido se rechaza');
      }
      const vencida = exigirExito(
        await store.consumir(clave, new Date(t0 + ventana + 1), ventana, 2),
        'tras vencer la primera marca',
      );
      afirmar(vencida, 'al vencer la primera marca tiene que volver a entrar');
    },
  },
  {
    nombre: 'las claves son independientes',
    ejecutar: async (store) => {
      const ahora = INSTANTE_DE_CONTRATO;
      const agotada = 'contrato-cupo-independiente-a';
      exigirExito(await store.consumir(agotada, ahora, 3_600_000, 1), 'gastar el único');
      const otra = exigirExito(
        await store.consumir('contrato-cupo-independiente-b', ahora, 3_600_000, 1),
        'otra clave',
      );
      afirmar(otra, 'agotar una clave no toca a las demás');
      const misma = exigirExito(
        await store.consumir(agotada, ahora, 3_600_000, 1),
        'misma clave',
      );
      afirmar(!misma, 'la clave agotada sigue agotada');
    },
  },
];

export const INSTANTE_DE_CONTRATO = new Date('2026-08-27T12:00:00.000Z');

function solicitudDeEjemplo(): SolicitudQr {
  return {
    cobroId: 'cobro-contrato',
    montoCentavos: 12_345 as SolicitudQr['montoCentavos'],
    // 24 h: la vigencia máxima del proveedor más restrictivo (BNB).
    venceEn: new Date(INSTANTE_DE_CONTRATO.getTime() + 24 * 3_600_000),
    concepto: 'Caso de contrato',
    qrVersion: 1,
    origenEsperado: 'api-baneco',
  };
}
