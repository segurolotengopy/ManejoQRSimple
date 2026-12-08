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

`firebase deploy` SOLO manual y pedido explícitamente por el dueño (está en la
lista deny de `.claude/settings.json`). CI valida; no despliega. Si más adelante
se automatiza, será con Workload Identity Federation como en WhatsApp-Modular
(docs/09 de ese repo), nunca con llaves estáticas en GitHub.
