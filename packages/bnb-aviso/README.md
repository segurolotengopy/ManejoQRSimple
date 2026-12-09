# @mqs/bnb-aviso

Receptor del aviso de pago del BNB (`POST /<secreto>/ReceiveNotification`).
**Guarda el aviso y nada más**: no confirma ni cambia cobros, no tiene
credenciales del banco y no lo consulta. No depende de ningún otro paquete
`@mqs/*` (`npm run deps:check` lo exige). **No está desplegado.**

## Qué pasa con cada petición

En este orden: método `POST`, IP, secreto en la ruta, `Content-Type`
`application/json` (se admite `; charset=…`), cuerpo de hasta 8192 bytes, JSON,
esquema y guardado. Cualquier fallo es **404 sin cuerpo** y no toca el almacén.

| Resultado | Respuesta |
|---|---|
| Aviso nuevo o repetido | 200 `{"success": true, "message": "OK"}` |
| Fallo del almacén | 503 `{"success": false, "message": "Error temporal"}` |

Se guarda en `avisosBnb/{QRId}_{VoucherId}` con `create()`: `qrId`, `voucherId`,
`transactionDateTime` (texto, tal como llega), `recibidoEn` y `originName`.
En el registro solo salen `resultado`, y según el caso `qrId`, o `motivo` e
`ipOrigen`.

## Configuración

- `config/ips-bnb.json`: IP sueltas o CIDR del banco. **Hoy está vacío: no entra
  nadie.** Una entrada inválida (o un `/0`) invalida la lista entera.
- Secreto `BNB_AVISO_SECRETO_RUTA`: `^[A-Za-z0-9_-]{43,128}$`, sin salto de línea
  final. Sin un valor válido no entra nadie.

## Publicación

Cómo se publica, quién autoriza y cómo se deshace: `docs/05-firebase-demo.md §6`.
Pendiente:

- Preparar el proyecto en Google (facturación, base, identidades) y publicar.
- Tras publicar, comprobar `SALTOS_DE_CONFIANZA = 1` contra un `X-Forwarded-For`
  real. La ruta exacta solo se confirma con el primer aviso aceptado.
- Crear el secreto (workflow) y, cuando responda el banco, cargar sus IP.

## Límite aceptado: el framework lee el cuerpo antes que este código

Aceptado por Andres el 2026-12-07, tras la auditoría de seguridad. En la nube,
`functions-framework` interpreta el cuerpo antes de llamar al manejador (tope práctico: el de
Cloud Run, 32 MiB). Es una excepción declarada a dos criterios:

- Un JSON mal formado recibe 400 en lugar de 404, desde cualquier IP, sin pasar por el filtro.
- El error de ese caso queda en Cloud Logging con un trozo del cuerpo.
- Pedidos enormes pueden ocupar las dos instancias y dejar sin entrar un aviso real. El aviso
  no es la fuente de verdad: la confirmación sale de la consulta al banco (aún sin cablear).

No se resuelve desde `onRequest`; haría falta un balanceador con Cloud Armor (con costo) o un
servicio propio en Cloud Run.

## Pendientes anotados de la revisión (no bloquean)

- Ninguna prueba de CI comprueba que `config/ips-bnb.json` se encuentre desde `dist/` tras el
  build (el workflow de publicación sí lo comprueba).
- Un error al leer el secreto o al abrir Firestore respondería 500, no 404 ni 503.
