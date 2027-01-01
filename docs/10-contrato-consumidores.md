# 10 — Contrato para proyectos consumidores

Cómo otro producto —NovuChat es el primero, y habrá más— pide un cobro por QR,
sabe cuándo se pagó y lo anula, **sin conocer nada del banco**.

Este documento es el contrato. Lo que no está acá, no es parte del contrato.

---

## 1. La regla que explica todo lo demás

**Ninguna operación de este contrato confirma un pago.**

Un consumidor puede crear un cobro, preguntar su estado, anularlo y listar los
suyos. No hay —ni va a haber— una operación con la que diga "esto ya se pagó".
Lo que un consumidor afirme sobre un pago vale exactamente lo mismo que el
comprobante que manda un pagador: es una señal, no una verdad (reglas #1 y
BANECO-1 de `CLAUDE.md`).

Un cobro pasa a `CONFIRMADO` por un solo camino: la **consulta saliente
autenticada** de este sistema al banco, conciliada por el dominio. La sostiene
el tipo `ConciliacionAprobada`, que solo fabrica `conciliar()`; no hay forma de
escribir una confirmación por otra vía sin que el compilador la rechace.

Consecuencia práctica para quien consume: **el estado que devuelve
`estadoCobro` es la fuente de verdad**. El aviso de confirmación (§4.6) es un
acelerador: llega antes, pero se puede perder, y preguntar por `estadoCobro`
tiene que llevar siempre al mismo resultado. Si construís tu lógica sobre el
aviso y no sobre el estado, el día que un aviso se pierda vas a tener un cobro
pagado que tu sistema no registró.

## 2. Qué no hace este proyecto por el consumidor

- **No le manda nada al pagador.** El QR se entrega como imagen; hacerlo llegar
  —WhatsApp, correo, pantalla— es del consumidor, por su canal. Por eso un
  cobro de consumidor no tiene teléfono: lo que no se recibe no se puede
  filtrar.
- **No guarda datos de su cliente.** La referencia externa es opaca. Sin
  nombre, sin teléfono, sin NIT. Este sistema no necesita saber de quién es el
  cobro.
- **No lleva ninguna lógica de negocio del consumidor.** Planes, meses
  adelantados, cortes, recordatorios y reintentos de cobranza son de quien
  cobra, no de quien emite el QR.

## 3. Autenticación

Un token por consumidor, en el header estándar:

```
Authorization: Bearer <token del consumidor>
```

El token se configura en el entorno de la API como `CONSUMIDOR_TOKEN_<ID>`
—por ejemplo `CONSUMIDOR_TOKEN_NOVUCHAT`—, con un mínimo de 32 caracteres. El
identificador del consumidor sale del nombre de la variable, en minúsculas y
con los guiones bajos convertidos en guiones: `CONSUMIDOR_TOKEN_NOVUCHAT` es el
consumidor `novuchat`.

Una variable por consumidor, y no una lista dentro de una sola: así cada token
se rota, se revoca y se audita por separado. Un token corto, o el marcador de
la plantilla sin llenar, **corta el arranque de la API**.

Cada consumidor tiene además un **cupo de QRs por hora**
(`CONSUMIDOR_MAX_QRS_POR_HORA`, 60 por defecto). No es contra el uso normal:
es contra un token filtrado pidiendo QRs en bucle, porque cada QR emitido
queda pagable hasta la medianoche y cientos no se alcanzan a anular. Pasado el
cupo, `crearCobro` responde `429 CUPO_POR_HORA_AGOTADO`. El contador es compartido y
sobrevive a los reinicios de la API; si no responde, `crearCobro` responde `503` y no emite.
**Cada intento gasta cupo**, también el reintento de un pedido idempotente o el que sigue a
un 503 posterior al contador (por ejemplo, del banco). Incluso un 503 por vencimiento del
propio contador puede haber gastado un lugar (la transacción pudo completarse después de que
la API dejó de esperar), así que reintentar puede acercar al `429`: no hay que reintentar en
bucle. Además, las llamadas de un mismo consumidor se ponen en cola en cada proceso y cada una
tiene su propio límite de 5 s: con el contador caído, un `503` puede tardar más de 5 s (hasta
N×5 s con N pedidos simultáneos). Conviene que el cliente use un plazo propio y no asuma que el
`503` llega rápido.

**Ningún token puede valer para dos identidades.** Si el del dueño y el de un
consumidor —o los de dos consumidores— fueran iguales, la API no arranca: uno
entraría como el otro.

**Cada consumidor cobra en UNA cuenta, y tiene que decir cuál.** Junto a su
token va `CONSUMIDOR_CUENTA_<ID>=<alias>`, con el alias de la cuenta de cobro
—un rótulo, nunca el número de cuenta—. Cada cuenta se atiende con su propio
proceso y su propio archivo de credenciales, así que el alias tiene que ser el
de esa API. **La API no arranca** si a un consumidor le falta la cuenta, si el
valor no es un alias válido, si es el de otra cuenta, o si hay una cuenta
declarada sin su token: no existe una cuenta por defecto a la que caer. El
mensaje de error nunca repite el valor inválido, porque podría ser un número de
cuenta pegado por error.

**La cuenta sale de la identidad, jamás del pedido.** El consumidor no la elige
ni la ve: ningún campo del cuerpo, de la ruta, de la query ni de una cabecera
la fija, y la respuesta y el aviso no la nombran.

Dos superficies separadas, no dos niveles de permiso de la misma:

| Prefijo | Quién | Qué |
| :--- | :--- | :--- |
| `/api/…` | el dueño | su consola: crear, enviar, renovar, revisar, resolver |
| `/api/v1/…` | un consumidor | este contrato |

Un token de consumidor no abre **ninguna** ruta del dueño, ni siquiera de
lectura, y el dueño no entra por el contrato. El cruce responde **404**, no
403: un 403 confirmaría que la ruta del otro lado existe. Por el mismo motivo,
el cobro de otro consumidor responde 404 y no 403. Lo mismo vale para un cobro
del **mismo consumidor en otra cuenta**: por id, por referencia, en la imagen
del QR, al anular y en el listado, no existe para quien lo pide.

## 4. Las cuatro operaciones

Todos los montos van y vienen como **texto decimal con punto** (`"150.50"`),
nunca como número: un `number` de JSON ya perdió cuántos decimales traía y
arrastra el error de punto flotante que la regla #5 prohíbe.

### 4.1 `crearCobro` — `POST /api/v1/cobros`

```json
{
  "referenciaExterna": "plan-2026-09-cliente-4471",
  "concepto": "Plan mensual septiembre",
  "monto": "150.50",
  "horasDeVigencia": 72
}
```

| Campo | Obligatorio | Qué |
| :--- | :--- | :--- |
| `referenciaExterna` | sí | Opaca y única por consumidor. Letras, números y `: _ . -`, hasta 120 caracteres. |
| `concepto` | sí | Hasta 100 caracteres. **Lo ve quien paga, en su app bancaria**: no pongas ahí datos de tu cliente. |
| `monto` | sí | Decimal con punto, hasta dos decimales. |
| `horasDeVigencia` | no | Por defecto, la del servidor (72 h). |

Respuesta **201** (cobro nuevo) o **200** (reintento: ya existía):

```json
{
  "cobro": {
    "id": "cons-9f2a…",
    "referenciaExterna": "plan-2026-09-cliente-4471",
    "estado": "QR_ACTIVO",
    "monto": "150.50",
    "moneda": "BOB",
    "concepto": "Plan mensual septiembre",
    "creadoEn": "2026-09-19T14:03:11.000Z",
    "qr": { "version": 1, "venceEn": "2026-09-22T14:03:11.000Z", "imagenDisponible": true },
    "pago": null
  },
  "imagenQrBase64": "iVBORw0KGgo…"
}
```

**Idempotencia por referencia externa.** Dos pedidos con la misma
`referenciaExterna` devuelven el mismo cobro y **un solo QR**. Es lo que impide
que un reintento —un timeout, un reinicio a mitad de camino— le cobre dos veces
al mismo cliente. No es una búsqueda previa, que sería una carrera: el id del
cobro se deriva de `(consumidor, referenciaExterna)` y la creación es atómica.

Un pedido con la misma referencia y **otro importe** no es un reintento: es un
error de quien llama, y se rechaza con `409 IMPORTE_DISTINTO_CON_MISMA_REFERENCIA`
en vez de elegir uno de los dos importes.

Lo que se compara es **solo el importe**. Si repetís la referencia con otro
concepto u otra vigencia, recibís el cobro original tal como estaba: el
concepto y el vencimiento del primero son los que valen. Y si ese cobro ya
está `VENCIDO`, `ANULADO`, `RECHAZADO` o `CONFIRMADO`, también lo recibís tal
cual, con 200 — **una referencia externa no se recicla**. Mirá el `estado`
antes de mostrarle el QR a alguien; para volver a cobrar, usá una referencia
nueva.

| Respuesta | Cuándo |
| :--- | :--- |
| `201` | Cobro nuevo, con su QR. |
| `200` | Ya existía: mismo cobro, mismo QR, ningún cargo nuevo. |
| `400 CUERPO_INVALIDO` · `400 MONTO_INVALIDO` | El pedido está mal formado. |
| `409 IMPORTE_DISTINTO_CON_MISMA_REFERENCIA` | Misma referencia, otro importe. |
| `429 CUPO_POR_HORA_AGOTADO` | Este consumidor pidió demasiados QRs en la última hora. |
| `502 PROVEEDOR_RECHAZO` | El banco rechazó la emisión. |
| `502 PROVEEDOR_RECHAZO` · `503 SERVICIO_NO_DISPONIBLE` en un alta repetida | El cobro ya está `CONFIRMADO` y no se pudo leer su pago (ver §4.2). |
| `502 QR_SUELTO_EN_EL_PROVEEDOR` | No se pudo registrar el QR **y** el banco tampoco lo anuló. No hay cobro, pero puede haber un QR cobrable: avisá y no reintentes con la misma referencia hasta que se revise. |
| `503 SERVICIO_NO_DISPONIBLE` | Un servicio externo no respondió (el banco o el contador del cupo). Reintentable, y el reintento es seguro; si el contador falló, no se emitió nada. |

En la prueba controlada en producción se suman `400 MONTO_SOBRE_LIMITE_DE_PRUEBA`
y `409 LIMITE_DE_PRUEBA`: son los topes de esa prueba, no del contrato.

### 4.2 `estadoCobro` — `GET /api/v1/cobros/:id` · `GET /api/v1/cobros/por-referencia/:referencia`

Las dos devuelven lo mismo. Usá la que te quede cómoda: la referencia externa
es tuya y no tenés que guardar nuestro id si no querés.

```json
{
  "cobro": {
    "id": "cons-9f2a…",
    "referenciaExterna": "plan-2026-09-cliente-4471",
    "estado": "CONFIRMADO",
    "monto": "150.50",
    "moneda": "BOB",
    "concepto": "Plan mensual septiembre",
    "creadoEn": "2026-09-19T14:03:11.000Z",
    "qr": { "version": 1, "venceEn": "2026-09-22T14:03:11.000Z", "imagenDisponible": true },
    "pago": {
      "confirmadoEn": "2026-09-19T14:04:02.000Z",
      "ocurridoEn": "2026-09-19T14:03:52.000Z",
      "monto": "150.50",
      "riel": "api-baneco",
      "confirmadoPor": "automatico"
    }
  }
}
```

- `pago` es `null` mientras el cobro no esté `CONFIRMADO`. Si está `CONFIRMADO` y
  la lectura de su pago falla, la consulta responde `503` (reintentable) o `502` en
  vez de `200` sin él.
- Ante un `502` en un alta repetida o al consultar por tu referencia, **no emitas el
  mismo cobro con otra referencia** hasta conocer su estado: puede estar ya pagado.
  Un `502` no es un `404` y no permite concluir que el cobro no existe.
- `ocurridoEn` es cuándo lo dice el banco; `confirmadoEn`, cuándo lo dio por
  bueno este sistema. En la prueba en producción la diferencia fue de segundos.
- `riel`: `api-baneco` o `api-bnb` (la consulta autenticada a la API de ese banco),
  `scraping-yape` (el riel diferido) o `simulado` (solo en el demo: un cobro cuyo QR y
  cuyo detector son simulados; nunca aparece contra el banco real). `null` si la
  evidencia no lo registra.
- `confirmadoPor`: `automatico` (concilió solo) o `revision-manual` (lo resolvió
  una persona, sobre un abono que el banco igualmente reportó — sin detección
  del banco no hay confirmación, tampoco manual).

**Esta consulta no toca el banco.** Lee el estado guardado, que mantiene al día
el satélite con su propia consulta autenticada. Así un consumidor que pregunta
seguido no puede, sin querer, generar tráfico contra la cuenta del banco ni
hacer que se bloquee el usuario de la API (amenaza T8).

### 4.3 `anularCobro` — `POST /api/v1/cobros/:id/anular`

Cuerpo opcional: `{ "motivo": "el cliente canceló el plan" }`.

Tres desenlaces, distinguidos:

| Respuesta | Qué pasó |
| :--- | :--- |
| `200 { "resultado": "ANULADO", … }` | El QR quedó muerto en el banco. Repetirlo sobre un cobro ya anulado devuelve lo mismo: el reintento es inofensivo. |
| `409 PAGADO_NO_SE_ANULA` | Hay plata. No se anuló nada. Consultá el estado. |
| `409 PAGO_TARDIO_EN_REVISION` | Llegó un pago sobre el QR vencido. El cobro pasó a revisión manual; lo decide una persona. |

Los dos últimos son errores HTTP y no un `resultado` dentro de un 200 a
propósito: un consumidor que solo mira el código tiene que enterarse de que
**no** anuló.

Por qué hay que anular de verdad y no solo "olvidarse" del cobro: el banco
vence los QR **por día, no por hora** (respuesta C4 de Baneco). Un cobro que
para vos ya no existe seguiría cobrable hasta la medianoche. Por eso este
sistema exige la constancia de anulación del banco antes de soltar un QR.

Y por qué los dos casos se distinguen acá aunque el banco no los distinga: en
la prueba en producción, `cancelQR` devolvió el mismo `responseCode 403` sobre
un QR ya anulado y sobre uno pagado (`Integraciones/baneco/02-hallazgos-produccion.md`
§3.1). El adaptador consulta el estado para desambiguar; el consumidor recibe
la respuesta ya desambiguada.

### 4.4 `listarCobros` — `GET /api/v1/cobros?desde=&hasta=&limite=`

Los cobros propios de un rango, para conciliar contra tu propio sistema.

| Parámetro | Por defecto | Notas |
| :--- | :--- | :--- |
| `desde` | 7 días antes de `hasta` | ISO 8601 **con zona** (`Z` o `±hh:mm`). |
| `hasta` | ahora | Exclusivo, para que dos rangos contiguos no compartan un cobro. |
| `limite` | 50 | De 1 a 100. |

La zona es obligatoria a propósito: el banco informa en hora de Bolivia
(respuesta D7) y el consumidor puede estar en otra. Una fecha sin zona
obligaría a adivinar cuál, y adivinar mal corre un cierre de día entero.

Respuesta:

```json
{
  "desde": "2026-09-12T14:03:11.000Z",
  "hasta": "2026-09-19T14:03:11.001Z",
  "limite": 50,
  "truncado": false,
  "cobros": [ { "id": "cons-9f2a…", "…": "…" } ]
}
```

`truncado: true` significa que vinieron tantos como el límite y puede haber
más: acortá el rango o subí el límite, no supongas que los viste todos.

Rango máximo: 92 días (`400 RANGO_DEMASIADO_LARGO`).

Si no se puede leer el pago de un solo cobro `CONFIRMADO` del rango, falla el
listado entero (`503` o `502`): una conciliación incompleta con `200` sería peor.
Con un `502`, acortá el rango o consultá por id.

### 4.5 La imagen del QR — `GET /api/v1/cobros/:id/qr`

```json
{ "imagenQrBase64": "iVBORw0KGgo…", "venceEn": "2026-09-22T14:03:11.000Z" }
```

Viene también en la respuesta de `crearCobro`, para que no haga falta una
segunda llamada. Este endpoint sirve para volver a pedirla.

`404 SIN_IMAGEN` si el cobro no tiene la imagen guardada: el QR existe en el
banco igual, pero no se pudo archivar el PNG. El `estado` del cobro sigue
siendo la verdad; la imagen, no.

### 4.6 El aviso de confirmación — `POST` a tu URL

Cuando un cobro tuyo llega a `CONFIRMADO`, te avisamos. **Es un acelerador, no
la fuente de verdad**: llega antes que tu próxima consulta, pero se puede
perder, repetir o llegar tarde. `estadoCobro` siempre gana.

Es **opcional**. Sin configurarlo, el contrato funciona igual y consultás.

#### Cómo se configura

Dos variables en el entorno de este sistema, que nos pasás vos:

```
CONSUMIDOR_AVISO_URL_<ID>      https://tu-sistema/avisos/cobros
CONSUMIDOR_AVISO_SECRETO_<ID>  <32 caracteres o más, al azar>
```

Las dos o ninguna, y la URL tiene que ser **https**. Una URL sin secreto
mandaría avisos sin firmar, que es peor que no mandarlos: no podrías
distinguirlos de los que te invente cualquiera que descubra tu URL.

#### Qué recibís

```
POST /tu-url
Content-Type: application/json; charset=utf-8
X-MQS-Firma: t=1790000000,v1=9f2a…
```

```json
{
  "evento": "cobro.confirmado",
  "idEvento": "cons-9f2a…",
  "cobro": {
    "id": "cons-9f2a…",
    "referenciaExterna": "plan-2026-09-cliente-4471",
    "estado": "CONFIRMADO",
    "monto": "150.50",
    "moneda": "BOB",
    "pago": {
      "confirmadoEn": "2026-09-20T14:04:02.000Z",
      "ocurridoEn": "2026-09-20T14:03:52.000Z",
      "monto": "150.50",
      "riel": "api-baneco",
      "confirmadoPor": "automatico"
    }
  }
}
```

**`cobro.pago.monto` es lo que entró al banco; `cobro.monto` es lo que pedía el
cobro.** Coinciden en el camino normal, porque conciliar exige monto exacto.
Pero si el banco reportó un abono por menos y el dueño lo aceptó a mano, el
cobro queda `CONFIRMADO` con menos plata de la pedida, y `pago.confirmadoPor`
viene `revision-manual`: **compará `pago.monto` con lo que vendiste antes de
entregar**, no `cobro.monto`. Es exactamente la misma forma que devuelve
`estadoCobro`: `cobro.pago` es el mismo bloque en los dos canales, y los dos
tienen que decir lo mismo.

Los mismos campos que `estadoCobro`, y por la misma razón: nada del pagador,
ningún identificador del banco.

#### Verificá la firma. Siempre.

`X-MQS-Firma` trae `t=<segundos unix>,v1=<hmac hexadecimal>`. El HMAC es
**SHA-256 sobre `<t>.<cuerpo crudo>`** con tu secreto.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

// Es la misma lógica que `verificarFirma` de `@mqs/avisos-consumidor`.
function firmaValida(cuerpoCrudo, cabecera, secreto, tolerancia = 300) {
  const campos = new Map(
    cabecera.split(',').map((p) => [p.slice(0, p.indexOf('=')).trim(), p.slice(p.indexOf('=') + 1).trim()]),
  );
  const t = campos.get('t');
  const recibida = campos.get('v1');
  if (!/^\d+$/.test(t ?? '') || recibida === undefined) return false;

  // Marca de tiempo: sin esto, un aviso interceptado se puede reenviar.
  if (Math.abs(Date.now() / 1000 - Number(t)) > tolerancia) return false;

  const esperada = createHmac('sha256', secreto).update(`${t}.${cuerpoCrudo}`).digest('hex');
  const a = Buffer.from(recibida);
  const b = Buffer.from(esperada);
  // `timingSafeEqual` lanza si los largos difieren: se compara el largo antes.
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Cuatro cosas que importan:

1. **Sobre el cuerpo crudo**, antes de parsearlo. Si serializás el JSON de
   nuevo, los bytes cambian y la firma no cierra.
2. **Comparación en tiempo constante.** Un `===` corta en la primera
   diferencia y deja adivinar la firma correcta carácter por carácter.
3. **Mirá `t`.** Descartá lo que tenga más de unos minutos: sin eso, quien
   intercepte un aviso válido puede reenviarlo cuando quiera.
4. **No dejes que una cabecera mal formada tire una excepción.** `timingSafeEqual`
   lanza `RangeError` si los largos difieren: quien descubra tu URL podría mandar
   firmas basura en bucle y provocar un error por pedido. El ejemplo de arriba
   compara el largo primero y devuelve `false` ante cualquier cosa rara.

#### Contestá rápido, y deduplicá

- **Cualquier 2xx** cuenta como entregado. Cualquier otra cosa —o no
  contestar en 10 segundos— cuenta como fallo.
- **`idEvento` es estable entre reentregas.** Es la clave con la que tenés que
  deduplicar: un reintento trae el mismo `idEvento`, y procesarlo dos veces
  sería entregar dos veces lo que vendiste.
- **Contestá y después procesá.** Si tardás, cortamos y reintentamos; vas a
  recibirlo de nuevo.

#### Reintentos

Espera creciente: 30 s, 1 min, 5 min, 15 min, 1 h, 6 h y después **una vez por
día, sin límite de intentos**. Un aviso no se abandona en silencio: si
estuviste caído una semana, lo recibís cuando volvés.

Un 4xx también se reintenta. Un 404 puede ser un despliegue a medio camino, y
darlo por perdido sería perder el aviso para siempre.

#### Cuándo NO te llega

- Tu cobro no llegó a `CONFIRMADO`. Un cobro en `EN_REVISION` no avisa: lo está
  mirando una persona.
- El cobro dejó de estar confirmado entre que se encoló el aviso y que se iba a
  entregar. No se manda un aviso que el estado ya no sostiene.
- No configuraste URL y secreto.

## 5. Estados que puede ver un consumidor

Son los del dominio (`CLAUDE.md`, "Máquina de estados del cobro"):

| Estado | Qué significa para el consumidor |
| :--- | :--- |
| `BORRADOR` | El cobro quedó reservado pero su QR no se llegó a emitir (el banco falló). `qr` viene en `null`. Reintentá `crearCobro` con la **misma** referencia: retoma este cobro en vez de crear otro. |
| `QR_ACTIVO` | El QR existe y se puede pagar. |
| `PAGO_DETECTADO` | El banco reportó un abono; todavía no concilió. **Todavía no cobres por pagado.** |
| `CONFIRMADO` | Plata conciliada. Terminal. |
| `EN_REVISION` | Algo no cerró (monto distinto, pago fuera de vigencia, duplicado). Lo mira una persona. |
| `VENCIDO` | El QR venció sin pago y quedó anulado en el banco. |
| `ANULADO` | Anulado. Terminal. |
| `RECHAZADO` | Una persona resolvió que no correspondía cobrar. Terminal. |

`ENVIADO` y `COMPROBANTE_RECIBIDO` no aparecen en los cobros de consumidor:
son de los cobros que el dueño manda por WhatsApp desde su consola.

**Solo `CONFIRMADO` es "está pagado".** `PAGO_DETECTADO` es una detección sin
conciliar, y existe como estado aparte justamente para que nadie la confunda
con una confirmación.

## 6. Por qué el contrato entrega la imagen del QR y no su texto

`generateQR` de Banco Económico devuelve `qrId` y una **imagen PNG**, no la
cadena EMV. El contrato entrega la imagen, y eso alcanza:

- **Pagar un QR Simple no depende del banco que lo generó.** Es un protocolo
  interoperable: la app de cualquier banco boliviano lee el QR y paga. Está
  comprobado con plata real — en la prueba en producción, un QR emitido por
  Banco Económico se pagó desde el **BNB** y concilió igual
  (`Integraciones/baneco/02-hallazgos-produccion.md`, P3).
- **Generar el QR es la capa comercial del banco originador**, el que tiene la
  cuenta destino. Ningún sistema le va a pedir a un consumidor la cadena EMV
  para armar un QR: quien arma el QR es el banco, y lo que el consumidor
  necesita es mostrarlo.

Así que no hay una pregunta pendiente acá, ni un campo `qr.texto` esperando al
banco: el contrato entrega lo que hace falta para cobrar.

## 7. Errores, en general

Todos los errores tienen la misma forma:

```json
{ "error": { "codigo": "PAGADO_NO_SE_ANULA", "mensaje": "…", "detalle": { } } }
```

`codigo` es estable y es lo que hay que mirar; `mensaje` es para una persona y
puede cambiar. Ningún error lleva datos del pagador, identificadores del banco,
códigos de su API ni el nombre de sus métodos: la superficie del contrato
descarta ese detalle antes de responder. Sirve para que el dueño diagnostique
en su consola, y contarlo acá ataría el contrato al proveedor de hoy.

| HTTP | Cuándo |
| :--- | :--- |
| 400 | El pedido está mal formado (cuerpo, monto, rango). |
| 401 | Falta el token o no es válido. |
| 404 | No existe, o no es tuyo. No se distingue. |
| 405 | El método no aplica a esa ruta. |
| 409 | El pedido está bien, pero el estado del cobro no lo admite. |
| 429 | Se agotó el cupo de QRs por hora de este consumidor. |
| 502 | El banco rechazó la operación, o la base de datos falló de una forma que no se arregla reintentando. |
| 503 | Un servicio externo no respondió (el banco, el contador del cupo o la base de datos). **Reintentable** — y el reintento es seguro, porque crear es idempotente. Cada reintento de `crearCobro` gasta cupo. |

## 8. Lo que este contrato no tiene (todavía)

- **Renovar un QR vencido desde el contrato**: hoy la renovación la hace el
  dueño desde su consola. Un consumidor que quiera volver a cobrar usa una
  referencia externa nueva.
- **Elegir la cuenta por pedido**, o más de una cuenta por consumidor: cada
  consumidor cobra en la suya, fija en su configuración. Aceptar la cuenta en el
  cuerpo sería el camino para que un consumidor cobre en la de otro.
- **Paginación por cursor**: el listado se acota por rango y límite.
- **Reciclar una referencia externa**: una vez usada, identifica ese cobro para
  siempre. Para volver a cobrarle lo mismo a alguien, usá otra.

## 9. Referencias

- Reglas de negocio inviolables y máquina de estados: `CLAUDE.md`.
- Por qué el webhook del banco tampoco confirma: `01-arquitectura.md`, ADR-006,
  regla BANECO-1.
- Lo que la prueba con plata real dejó demostrado:
  `Integraciones/baneco/02-hallazgos-produccion.md`.
- `06-seguridad.md` — modelo de amenazas y dónde vive cada credencial.
