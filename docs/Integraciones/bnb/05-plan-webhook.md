# Plan: receptor del aviso de pago del BNB (webhook)

Fecha: 2026-12-07. Estado: **plan; nada construido ni desplegado.**

## Qué hace, y qué no

- Recibe `POST …/<secreto>/ReceiveNotification` por HTTPS.
- Valida el cuerpo con Zod y limita su tamaño.
- Guarda solo `QRId`, `VoucherId`, `TransactionDateTime` y la hora de recepción. **Descarta
  `originName`**, el banco de origen y la glosa. No registra el cuerpo en los logs.
- Responde `{"success": true, "message": "OK"}` también a un aviso repetido.
- **Nunca confirma un pago ni cambia un cobro.** No tiene credenciales del banco.

## Alojamiento

| Opción | Costo | Observación |
|---|---|---|
| **Cloud Functions 2.ª gen. en el proyecto `manejoqrsimple` (recomendada)** | Plan Blaze (tarjeta). Sin cargo hasta 2 millones de llamadas al mes | Mismo proyecto que la base de datos; sin servidor que mantener |
| VM de OCI ya existente | Sin costo nuevo | La comparte SeguroLoTengo, en producción financiera; más radio de impacto y operación manual |

Cifras de https://firebase.google.com/pricing, leídas el 2026-12-07. Ahí también: Firestore sin
cargo hasta 20 000 escrituras y 50 000 lecturas por día. La página no dice con una frase que
Functions exija Blaze; se infiere de que no figura en el plan gratuito. Pueden existir centavos
por compilación y almacenamiento de imágenes: no verificado. Se pone alerta de presupuesto.

## Seguridad

- **Filtrado por IP (decisión de Andres, 2026-12-07):** solo entran las direcciones del BNB;
  el resto recibe 404. La lista es configuración, no código. Sin lista del banco, el servicio
  no acepta a nadie.
- En Cloud Functions el filtro va en el código, sobre la dirección que agrega la
  infraestructura de Google a `X-Forwarded-For` (nunca la que declare el cliente). **Hay que
  comprobarlo en el despliegue antes de confiar en él.** Un cortafuegos delante (balanceador
  con Cloud Armor) tiene costo mensual y no se propone.
- Además, un secreto largo en la ruta, en Secret Manager, comparado con `timingSafeEqual`.
- Máximo de instancias bajo. El rechazo por IP ocurre después de recibir la llamada, así que
  un abuso igual consume invocaciones.
- Ni la IP ni el secreto convierten el aviso en confirmación: solo dispara la consulta al banco.

## Bloques (una rama y un PR cada uno)

1. Código del receptor y pruebas (emulador). Costo: nada. Prueba: aviso válido, repetido,
   mal formado, ruta equivocada, y que ningún cobro cambie de estado.
2. Configuración de despliegue y reglas de Firestore (colección de solo creación, sin acceso
   desde clientes). Revisión de seguridad.
3. Blaze, alerta de presupuesto, secreto y despliegue: **con un OK aparte para cada paso.**
4. Monitoreo externo de que la URL responde, con aviso por correo.

## Cómo se deshace

Se borra la función (la URL deja de responder), se avisa al banco y se puede volver al plan
gratuito. Los avisos guardados quedan como evidencia.

## Límite importante

Recibir el aviso **no basta para cobrar**: para confirmar un pago hace falta el adaptador del
BNB (`bnb-gateway`), que consulta el estado con credenciales de producción. Eso no está en
este plan.

## Decisiones pendientes

- Dónde alojarlo.
- Antes de dar la URL al banco, tener sus direcciones IP (pregunta 2) y confirmar la ruta (pregunta 3).
