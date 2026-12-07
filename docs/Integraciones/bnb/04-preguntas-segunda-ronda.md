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

1. ¿Cómo se registra nuestra URL y cómo se cambia después? ¿Es una por empresa o por cuenta?
2. ¿La URL debe terminar exactamente en `/ReceiveNotification`? ¿Podemos incluir en la ruta un
   identificador secreto?
3. ¿Cómo se autentica el banco al llamarnos? La documentación solo muestra `Content-Type`.
   ¿Pueden enviar firma, token o encabezado secreto?
4. ¿Desde qué direcciones IP llaman y qué requisitos tienen para el certificado HTTPS?
5. Si no respondemos o respondemos con error, ¿reintentan? ¿Cuántas veces y cada cuánto?
6. Como en pruebas no hay pagos, ¿pueden enviar una notificación de prueba a nuestra URL de
   producción sin un pago real?
7. ¿Pueden omitir `originName` (nombre del pagador)? No lo necesitamos.

### Paso a producción

8. ¿Qué requisitos tiene la afiliación? ¿Corresponde «QR simple» o «QR simple por terceros»?
9. ¿Cuáles son las URL de producción (HTTPS) y cómo se entregan las credenciales? La
   documentación solo trae las de pruebas, por HTTP.
10. ¿Qué costos, comisiones, monto mínimo y límites (por QR, por día) aplican?
11. Probaremos con pagos reales pequeños: ¿hay alguna restricción? ¿Cómo se devuelve un pago?

### Verificación del pago

12. ¿Existe una consulta por **fecha de pago**? La publicada es por fecha de generación.
13. ¿`amount` admite centavos? ¿Con cuántos decimales?
14. ¿Un QR con `expirationDate` 2022-06-15 se puede pagar hasta las 23:59 de ese día?
15. ¿En qué zona horaria vienen las fechas y horas?
16. ¿Qué pasa si alguien intenta pagar por segunda vez un QR de uso único?

### Anulación

17. ¿Qué `statusId` queda en un QR cancelado?
18. ¿Qué responde la cancelación si el QR ya fue pagado?
19. ¿Qué responde si el QR ya estaba cancelado o vencido?

### Operación

20. ¿Cuánto dura el token? ¿La credencial vence o se bloquea por intentos fallidos?
21. ¿Cuánto tarda un pago en verse en la consulta y con qué frecuencia máxima podemos consultar?
22. ¿Hay catálogo de errores y largo máximo de `gloss` y `additionalData`?
23. ¿Cuál es el contacto de soporte y cómo avisan los mantenimientos?
24. ¿Cuándo se acreditan los fondos y cómo se concilian con el extracto?

## Qué se retiró de la primera batería, y por qué

| Anterior | Motivo |
|---|---|
| A4 (pagos de prueba) | Contestada en la reunión: no hay pagos en pruebas. |
| A5 (especificación completa) | Ya tenemos la V2; las URL de producción quedan en la 9 y los errores en la 22. |
| C1 (monto y fecha de pago por QR) | El PDF los trae en la lista por fecha de generación (láminas 18 y 19). |
| C3 (catálogo de `statusId`) | El PDF da 1, 2, 3 y 4 (láminas 18 y 22); queda solo el estado tras cancelar (17). |
| C5 (`voucherId`) | El PDF lo define: 10 alfanuméricos, o «0» sin pago (láminas 22 y 28). El ejemplo muestra `null`; aceptaremos ambos. |
| D4 (cancelar uso múltiple) | El PDF: solo se cancelan los de uso único (lámina 24). |
| E5 (`notificationSuccess`) | Definido en la lámina 18. |
| E3, parte de la respuesta | Definida en la lámina 28; quedan los reintentos (5). |
| B5 (formato del `id`) | No hace falta preguntar: aceptaremos número o texto. |
| B6 (contenido de la imagen) | Lo comprobamos nosotros leyendo el primer QR generado. |
| F6 (otros bancos) | El PDF informa el banco de origen del pago (`sourceBank`), así que se paga desde otras entidades. |
| G1 a G4 (erratas del PDF) | No bloquean la integración. |

Dato menor para probar, no para preguntar: el ejemplo `curl` del token usa `username` y
`password`, y la tabla usa `accountId` y `authorizationId`.
