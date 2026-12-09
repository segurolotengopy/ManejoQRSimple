# Plan: receptor del aviso de pago del BNB (webhook)

Fecha: 2026-12-07. Estado: **plan; nada construido ni desplegado.**

## Qué hace, y qué no

- Recibe `POST …/<secreto>/ReceiveNotification` por HTTPS.
- Valida el cuerpo con Zod y limita su tamaño.
- Guarda `QRId`, `VoucherId`, `TransactionDateTime`, la hora de recepción y **`originName`**
  (nombre de quien paga; decisión de Andres: respaldo para el tenant y para el operador).
  Descarta el banco de origen y la glosa. No registra el cuerpo ni el nombre en los logs.
- `originName` solo llega en el aviso: si el aviso se pierde, no hay nombre. No es prueba de
  pago ni se usa para conciliar.
- Responde `{"success": true, "message": "OK"}` también a un aviso repetido.
- **Nunca confirma un pago ni cambia un cobro.** No tiene credenciales del banco.

## Si el aviso no llega o se atrasa

El respaldo es la consulta al **mismo BNB** (`bnb-gateway`, cada 30 segundos): detecta el pago
llegue o no el aviso. No se usa otra plataforma. Cuánto tarda el aviso, cuánto espera el banco
nuestra respuesta y si reintenta son preguntas abiertas (pregunta 6).

## Alojamiento: Firebase (decidido por Andres, 2026-12-07)

Cloud Functions de 2.ª generación en el proyecto `manejoqrsimple`. Exige el plan Blaze (tarjeta);
sin cargo hasta 2 millones de llamadas al mes.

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

## Orden de publicación

Se publica **cerrado**: la URL existe y se puede mandar en el correo al banco, pero no deja entrar
a nadie hasta cargar las direcciones IP que respondan (pregunta 2). La ruta se confirma con la
pregunta 3.

## Decisiones de Andres al planificar el código (2026-12-07)

- Mismo proyecto `manejoqrsimple`. Hoy no tiene base de datos, funciones ni facturación
  (Baneco corre en la computadora del dueño). La base que se cree servirá a ambos rieles.
- Región **`us-east1`**, preferencia de Andres (corregida el 2026-12-09; antes se había propuesto
  us-central1). La base no se puede mover después.
- El receptor es un paquete aislado, `bnb-aviso`; se ajusta la regla de dependencias de
  `CLAUDE.md` en su PR.
- La ruta lleva el secreto: se excluyen los registros de solicitudes de la función.
- Se publica **desde GitHub, con aprobación del dueño** en un entorno protegido; las reglas
  del proyecto prohíben desplegar y manejar secretos desde una sesión, y se mantienen.
