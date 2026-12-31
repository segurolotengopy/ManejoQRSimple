# 05 — Firebase: proyecto del demo

## 1. Proyecto

- **Proyecto Firebase:** ManejoQRSimple — cuenta **alberdi.andres@gmail.com**.
  - **project-id:** `manejoqrsimple`
  - **número de proyecto:** `658736385545`
  - Dato aportado por el dueño el 2026-08-27. Queda fijado en `.firebaserc`,
    así que ningún comando tiene que adivinarlo. Ni el id ni el número son
    secretos: identifican el proyecto, no dan acceso a él.
- **Plan:** empezar en Spark (gratuito). Functions HTTP puede requerir Blaze;
  si es el caso, decidir con el dueño ANTES de habilitar billing y registrar la
  decisión en ESTADO.md — mismo criterio de WhatsApp-Modular con GCP
  (su proyecto se mantuvo sin billing hasta necesitarlo).
  **Resuelto para Baneco (D2 y D3, 2026-08-27), y corregido el 2026-10-01:** la
  *vigilancia* del pago corre en el **satélite** (`@mqs/baneco-satelite`, fuera de
  Firebase), pero **la API también llama al banco** al emitir, anular y verificar un
  cobro (`functions/src/api/handlers.ts`, `consumidores.ts`). Cualquier despliegue de la
  API necesita salida a internet y, en Firebase o GCP, el plan Blaze, no Spark (ver
  `docs/11` §2.4). Sin webhook en la
  primera etapa (D3, confirmado por el banco en D4): no hay endpoint público que
  exponer. Si algún día se habilita (Hito B3), el endpoint y su decisión de plan se
  registran acá.
- **Servicios:** Firestore, Cloud Functions (`packages/functions`), Hosting
  (`packages/demo-web`), Storage (imágenes de QR y comprobantes).
- Todo el desarrollo local corre contra los **emuladores**
  (`firebase emulators:start`); ninguna prueba automatizada toca el proyecto real.

## 2. Colecciones de Firestore

```
cobros/{cobroId}                 estado, cliente (mínimo), montoCentavos,
                                 concepto, qrVersion, vencimiento,
                                 cuentaCobro (alias de la cuenta, obligatorio)
cobros/{cobroId}/qrs/{version}   historial de QRs emitidos (append-only)
cobros/{cobroId}/evidencia/{n}   transiciones y hechos (append-only)
abonos/{hashMovimiento}          detecciones del watcher SIMULADO (dedup por id de doc)
abonosSinConciliar/{clave}       pagos que el cierre diario no pudo atar a un cobro
                                 (id = clave del banco codificada; se cierran, no se borran);
                                 cuentaCobro = la cuenta del satélite que lo leyó
cuposConsumidor/{consumidorId}   cupo de QRs por hora de cada consumidor: `marcas`, los
                                 instantes (ms) de los QRs pedidos en la última hora
comprobantes/{messageId}         entradas del webhook (dedup por id de doc)
avisosBnb/{QRId}_{VoucherId}     avisos de pago del BNB tal como llegan (@mqs/bnb-aviso):
                                 solo se crean; ninguno confirma un cobro
```

`cuentaCobro` es obligatorio al leer: un documento sin él falla fuerte, y la API
y el satélite se niegan a arrancar si queda alguno sin cuenta. Hay dos índices
compuestos nuevos en `cobros`, que el emulador no exige y se despliegan con el
resto: `(cuentaCobro, estado)` para el satélite y `(consumidor.consumidorId,
cuentaCobro, creadoEn desc)` para el listado del consumidor.

**Todo lo que se lee de `abonos/*` es `watcher-simulado`**, diga lo que diga el documento en
su campo `origen` (se valida y se ignora), y un documento cuyo id empiece por `baneco:` (el
espacio de claves del banco) se descarta. Cuando el `yape-scraper` escriba ahí, el riel Yape
necesitará **su propio lector y su propio origen**: este lector no puede atribuirle abonos a
`scraper-yape` sin reabrir el hueco por el que un documento escrito a mano se hace pasar por
el banco (docs/06, T1).

Los ids de documento hacen la idempotencia estructural: escribir dos veces el
mismo `hashMovimiento` o `messageId` es un no-op detectable, no un duplicado.

## 3. Reglas de seguridad (principios)

- Cliente web (demo-web) autenticado con Firebase Auth (cuenta del dueño);
  nadie anónimo lee nada.
- `evidencia/*` y `qrs/*`: **create-only** (niega update y delete a todos los
  clientes; solo Functions con Admin SDK bajo las reglas del dominio).
- `abonos/*`: escribe únicamente la credencial del scraper (§4) —y, en el demo, el simulador de
  `tools/demo-local`—; demo-web solo lee. Lo que se lee de ahí es siempre `watcher-simulado`.
- `abonosSinConciliar/*`: los escribe el satélite (cierre diario) y los cierra la API,
  ambos con Admin SDK; ningún cliente escribe.
- `cuposConsumidor/*`: solo con Admin SDK (la API, en una transacción); la regla final de
  `firestore.rules` niega todo a los clientes. Un documento que no tenga la forma esperada hace
  que la API responda 503 y no emita: nunca se lo trata como vacío.
- Datos del cliente final: nombre y teléfono, nada más (regla inviolable #9).

## 4. Credencial del scraper (mínimo privilegio)

Service account dedicada SOLO para `yape-scraper` con permiso de escritura
acotado (custom role o reglas por auth uid) a `abonos/*` y lectura de los cobros
activos. La llave JSON vive en `~/.manejoqr/` (nunca en el repo — cubierta por
`.gitignore` y `.gitleaks.toml`), se rota si se sospecha exposición y se revoca
al retirar el scraper. La promoción a OCI exige una llave DISTINTA para la VM,
revocable por separado.

El **satélite de Baneco** (`@mqs/baneco-satelite`) necesita su propia credencial, con
el mismo criterio: distinta de la del scraper, revocable por separado, y acotada a
leer los cobros pendientes y escribir estado y evidencia. Se pasa por
`GOOGLE_APPLICATION_CREDENTIALS`; la llave vive en `~/.manejoqr/`, nunca en el repo.

## 5. Entornos

| Entorno | Dónde | Datos |
|---|---|---|
| local | emuladores Firebase | sintéticos, semilla con `npm run demo:sembrar` (`tools/demo-local`) |
| prueba en producción | emulador local persistente, uno por cuenta de cobro (`~/.manejoqr/emulador-<cuenta>`) | cobros reales de Bs 1 del dueño contra la API de producción del banco, con topes (docs/Integraciones/baneco/03) |
| demo | proyecto ManejoQRSimple | cobros reales de demostración del dueño |

~~Sin entorno de producción hasta tener API oficial.~~ **La API oficial de Banco Económico ya
existe y está probada** (P1 a P9 en dos cuentas), pero todavía no hay un entorno de producción:
qué significa y cómo se despliega es el bloque 4 (`docs/11-produccion-brechas-y-plan.md` y el
acta `docs/produccion/acta-v0.1.0.md`).

## 6. Despliegue

`firebase deploy` no se ejecuta desde una sesión (está en la lista deny de
`.claude/settings.json`). CI valida; no despliega. Lo único que se publica es el
**aviso del BNB** (`packages/bnb-aviso`) con las reglas e índices de Firestore,
desde GitHub, con Workload Identity Federation y sin llaves estáticas.

**Quién autoriza:** Andres, con un botón en el chat, **cada ejecución**. Claude
lanza el workflow con `AndresAlberdi` y aprueba el entorno con la segunda cuenta,
`segurolotengopy` (por eso el revisor del entorno `bnb-aviso` es esa cuenta y
tiene `prevent_self_review`). Sin el botón de esa ejecución no se aprueba.

| Pieza | Qué hace |
|---|---|
| `.github/workflows/bnb-aviso-secreto.yml` | Una sola vez: crea la clave de la ruta (`BNB_AVISO_SECRETO_RUTA`) y la URL para el banco (`BNB_AVISO_URL_BANCO`) en Secret Manager, sin mostrarlas. Si ya está creado, falla; una ejecución cortada se puede repetir |
| `.github/workflows/bnb-aviso-desplegar.yml` | Compila y publica `functions:bnb-aviso`, reglas e índices. Solo desde `main` |
| `despliegue/bnb-aviso/` | Lo que se sube: `package.json` y lockfile propios; `dist/` y `config/` los copia el workflow |
| `despliegue/herramientas/` | `firebase-tools` fijado por lockfile |

Proyecto `manejoqrsimple`, base y función en `us-east1`. El dueño copia la URL
completa desde la consola de Secret Manager (`BNB_AVISO_URL_BANCO`) para
mandarla al banco: es `https://bnbaviso-<número>.us-east1.run.app/<clave>/ReceiveNotification`.
Es un paso de persona (la URL lleva la clave) y se le pide con botón.

Como la ruta lleva la clave, **antes de publicar** se excluyen del sink
`_Default` los registros de pedidos del servicio `bnbaviso`
(`log_id("run.googleapis.com/requests")`).

### Cómo quedan limitadas las identidades

Se configura así, y así se comprueba antes de la primera publicación.

- **Proveedor OIDC** (emisor `https://token.actions.githubusercontent.com`), con la condición
  `assertion.repository_id=='1334695371' && assertion.repository_owner_id=='313242006' &&
  assertion.environment=='bnb-aviso' && assertion.ref=='refs/heads/main'` y el atributo
  `attribute.workflow_ref=assertion.workflow_ref`.
- **Cada cuenta solo la usa su workflow:** `roles/iam.workloadIdentityUser` para
  `principalSet://…/workloadIdentityPools/github/attribute.workflow_ref/segurolotengopy/ManejoQRSimple/.github/workflows/<archivo>@refs/heads/main`.
  `gh-bnb-despliegue` ↔ `bnb-aviso-desplegar.yml`; `gh-bnb-secreto` ↔ `bnb-aviso-secreto.yml`.
  Nunca se liga por `repository` ni por `sub`.
- **Entorno `bnb-aviso`:** revisor obligatorio, `prevent_self_review` y solo ramas protegidas.

| Cuenta | Roles |
|---|---|
| `bnb-aviso-run` (ejecución) | `datastore.user`; `secretmanager.secretAccessor` solo sobre `BNB_AVISO_SECRETO_RUTA` |
| `gh-bnb-secreto` | `secretmanager.admin`, **temporal: se quita apenas se crea el secreto** |
| `gh-bnb-despliegue` | `cloudfunctions.admin`, `run.admin`, `artifactregistry.reader`, `serviceusage.serviceUsageConsumer`, `firebaserules.admin`, `datastore.indexAdmin`, `firebase.viewer`; `secretmanager.viewer` sobre el secreto; `iam.serviceAccountUser` solo sobre `bnb-aviso-run` y la cuenta por defecto de Compute |

La lista de roles de despliegue no está comprobada: si la primera publicación falla con 403,
se agrega solo el permiso que nombre el error.

**Publicado el 2026-12-10 en `us-east1`** (secreto y función creados, reglas e índices publicados).
Lo que pasó y quedó hecho:

- La primera publicación falló por `iam.serviceAccounts.ActAs` sobre la cuenta de App Engine
  (`firebase-tools` lo exige): se dio `roles/iam.serviceAccountUser` a `gh-bnb-despliegue` sobre esa
  cuenta y se le quitó el rol Editor.
- La segunda terminó con error por falta de política de limpieza de Artifact Registry: se creó en
  `gcf-artifacts` (`us-east1`), borra imágenes de más de 1 día.
- La herramienta de Firebase habilitó por su cuenta la API `firebaseextensions.googleapis.com`.
- El rol `secretmanager.admin` de `gh-bnb-secreto` se retiró tras crear el secreto.

**Pendientes (no bloquean):** quitar el rol Editor a la cuenta por defecto de Compute (hoy compila
la función; antes necesita un rol de reemplazo mínimo); decidir la recuperación a un punto en el
tiempo de Firestore; comprobar `can_admins_bypass` del entorno `bnb-aviso`.

**Volver atrás:** quitar a `allUsers` el rol `roles/run.invoker` del servicio
corta el acceso al instante; luego se deshabilitan el proveedor de identidad y
las cuentas de servicio. Borrar la función o los secretos lo hace el dueño desde
la consola (las sesiones no pueden): es un paso de persona y se le pide con botón.
