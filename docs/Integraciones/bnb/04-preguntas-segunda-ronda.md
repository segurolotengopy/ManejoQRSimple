# BNB — Segunda batería de preguntas (depurada contra el PDF)

Fecha: 2026-12-07. Estado: **lista para enviar; no enviada.** Reemplaza a
`03-preguntas-al-banco.md`.

Contexto de la reunión de Andres con el BNB (anterior a esta fecha): el banco pide que le
enviemos la URL del webhook, y **su ambiente de pruebas no permite pagos**. La verificación de
punta a punta, y por tanto el webhook, van directo a producción.

## El webhook según el PDF (láminas 26 a 28)

- La URL es **nuestra**: el PDF solo muestra un marcador, `https:/XXXXXXXXX/ReceiveNotification`.
- `POST`, `Content-Type: application/json`.
- Campos: `QRId`, `Gloss`, `sourceBankId`, `originName`, `VoucherId`, `TransactionDateTime`,
  `additionalData`.
- Respuesta esperada: `{"success": true, "message": "OK"}`.
- No documenta autenticación, direcciones de origen ni reintentos.
- Hoy **no existe** ese servicio en el repositorio ni hay nada desplegado.

## Preguntas para el banco (texto para copiar)

Estimados: revisamos la documentación «Medio de Pago QR / Notificación V2». Para completar la
integración, les agradeceremos responder lo siguiente.

### Notificación de pago (webhook)

**Cómo les daremos acceso.** Publicaremos el servicio por HTTPS y permitiremos la entrada
**solo desde las direcciones IP del BNB** (filtrado por IP). Cualquier otro origen será
rechazado. Por eso necesitamos sus direcciones antes de activar el servicio.

**Formato que esperamos, conforme a su documentación** («Notificación de pagos QR»):

```
POST https://<nuestro-dominio>/<ruta>/ReceiveNotification
Content-Type: application/json
```

```json
{
  "QRId": "1",
  "Gloss": "1",
  "sourceBankId": 1,
  "originName": "JUAN PEREZ",
  "VoucherId": "1J9F121212",
  "TransactionDateTime": "19/10/2020 17:30:15",
  "additionalData": ""
}
```

| Campo | Según su documentación |
|---|---|
| `QRId` | ID del QR que retorna la petición de código QR |
| `Gloss` | El campo `gloss` informado al generar el QR |
| `sourceBankId` | Entidad financiera desde la que se pagó |
| `originName` | Titular de la cuenta desde la que se pagó |
| `VoucherId` | Código de notificación, alfanumérico de 10 caracteres, identifica la transacción |
| `TransactionDateTime` | Fecha y hora en que la transacción fue reportada |
| `additionalData` | Datos adicionales enviados al generar el QR (opcional) |

Responderemos:

```json
{"success": true, "message": "OK"}
```

En caso de error, `message` llevará la descripción.

En el primer ejemplo de su documentación el campo figura como `"sourceBankId:" 1`; entendemos
que el correcto es `"sourceBankId": 1`.

1. ¿Confirman que el formato anterior es el vigente en producción?
2. ¿Desde qué **direcciones IP o rangos** llamarán en producción? ¿Son fijas? ¿Con cuánta
   anticipación avisan un cambio?
3. ¿Cómo se registra nuestra URL y cómo se cambia? ¿Es una por empresa o por cuenta? ¿Puede
   tener una ruta propia antes de `/ReceiveNotification`?
4. Además del filtrado por IP, ¿pueden enviar una firma, token o encabezado secreto? La
   documentación solo muestra `Content-Type`.
5. ¿Qué requisitos tienen para el certificado HTTPS?
6. Si no respondemos o respondemos con error, ¿reintentan? ¿Cuántas veces y cada cuánto?
7. Como en pruebas no hay pagos, ¿pueden enviar una notificación de prueba a nuestra URL de
   producción sin un pago real?
8. ¿Pueden omitir `originName`? No lo necesitamos.

### Paso a producción

9. ¿Qué requisitos tiene la afiliación? ¿Corresponde «QR simple» o «QR simple por terceros»?
10. ¿Cuáles son las URL de producción (HTTPS) y cómo se entregan las credenciales? La
   documentación solo trae las de pruebas, por HTTP.
11. ¿Qué costos, comisiones, monto mínimo y límites (por QR, por día) aplican?
12. Probaremos con pagos reales pequeños: ¿hay alguna restricción? ¿Cómo se devuelve un pago?

### Verificación del pago

13. ¿Existe una consulta por **fecha de pago**? La publicada es por fecha de generación.
14. ¿`amount` admite centavos? ¿Con cuántos decimales?
15. ¿Un QR con `expirationDate` 2022-06-15 se puede pagar hasta las 23:59 de ese día?
16. ¿En qué zona horaria vienen las fechas y horas?
17. ¿Qué pasa si alguien intenta pagar por segunda vez un QR de uso único?

### Anulación

18. ¿Qué `statusId` queda en un QR cancelado?
19. ¿Qué responde la cancelación si el QR ya fue pagado?
20. ¿Qué responde si el QR ya estaba cancelado o vencido?

### Operación

21. ¿Cuánto dura el token? ¿La credencial vence o se bloquea por intentos fallidos?
22. ¿Cuánto tarda un pago en verse en la consulta y con qué frecuencia máxima podemos consultar?
23. ¿Hay catálogo de errores y largo máximo de `gloss` y `additionalData`?
24. ¿Cuál es el contacto de soporte y cómo avisan los mantenimientos?
25. ¿Cuándo se acreditan los fondos y cómo se concilian con el extracto?

### Agregadas (monto pagado y token)

26. La lista de QR devuelve el monto del QR generado. ¿Puede el pagador cambiar el monto de un
    QR? ¿Dónde se ve el monto realmente pagado?
27. Para pedir el token, ¿los campos son `accountId` y `authorizationId`, como en la tabla, o
    `username` y `password`, como en el ejemplo?

## Qué se retiró de la primera batería, y por qué

| Anterior | Motivo |
|---|---|
| A4 (pagos de prueba) | Contestada en la reunión: no hay pagos en pruebas. |
| A5 (especificación completa) | Ya tenemos la V2; las URL de producción quedan en la 10 y los errores en la 23. |
| C1 (monto y fecha de pago por QR) | El PDF los trae en la lista por fecha de generación (láminas 18 y 19). |
| C3 (catálogo de `statusId`) | El PDF da 1, 2, 3 y 4 (láminas 18 y 22); queda solo el estado tras cancelar (18). |
| C5 (`voucherId`) | El PDF lo define: 10 alfanuméricos, o «0» sin pago (láminas 22 y 28). El ejemplo muestra `null`; aceptaremos ambos. |
| D4 (cancelar uso múltiple) | El PDF: solo se cancelan los de uso único (lámina 24). |
| E5 (`notificationSuccess`) | Definido en la lámina 18. |
| E3, parte de la respuesta | Definida en la lámina 28; quedan los reintentos (6). |
| B5 (formato del `id`) | No hace falta preguntar: aceptaremos número o texto. |
| B6 (contenido de la imagen) | Lo comprobamos nosotros leyendo el primer QR generado. |
| F6 (otros bancos) | El PDF informa el banco de origen del pago (`sourceBank`), así que se paga desde otras entidades. |
| G1 a G4 (erratas del PDF) | No bloquean la integración. |
