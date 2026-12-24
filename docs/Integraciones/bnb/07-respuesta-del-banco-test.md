# 07 — Respuesta del BNB: documentación y ambiente TEST (2026-12-10 a 2026-12-18)

Sin credenciales ni identificadores de acceso: viven fuera del repo (regla 2).

## Qué entregó el banco
- «Documentación QR API Market 2026» (PDF) y credenciales de ambiente TEST, URL
  `http://test.bnb.com.bo` (**solo HTTP** en la documentación).
- Servicios: token (`/ClientAuthentication.API/api/v1/auth/token`), `UpdateCredentials`,
  `QRSimple.API/api/v1/main/getQRWithImageAsync`, `getQRbyGenerationDateAsync`, `getQRStatusAsync`
  (1 = No usado, 2 = Usado, 3 = Expirado, 4 = Con error), `CancelQRByIdAsync`. Bearer en cabecera.

## Hallazgos que cambian el trabajo
1. **`UpdateCredentials` es obligatorio la primera vez**, antes de consumir cualquier servicio. La clave
   nueva exige ≥ 15 caracteres con letra, número y carácter especial. Es irreversible: pide OK de Andres,
   y la clave nueva se guarda fuera del repo. `bnb-gateway` no lo implementa; va en un script revisado.
2. **El aviso trae dos campos nuevos, `amount` y `currencyId`.** `bnb-aviso` los ignora (el esquema Zod
   no es estricto) y no los usa para confirmar: sigue valiendo BNB-1, solo la consulta autenticada confirma.
3. **HTTP en test.** `packages/bnb-gateway/src/config.ts` solo acepta https (http en localhost). Se
   propone permitir http únicamente con `BNB_ENV=test`; en producción, https siempre. En test, las
   credenciales y el token viajarían sin cifrar: se pidió URL HTTPS al banco.
4. **El ejemplo del token es inconsistente:** `username`/`password` en el `curl`, `accountId`/`authorizationId`
   en la tabla. El gateway usa la tabla; se confirma en la primera prueba real.

## Estado de la conexión
Desde la red de Andres, `test.bnb.com.bo` cierra la conexión sin responder (HTTP y HTTPS), antes de
cualquier autenticación. Se sospecha filtro por IP, sin confirmar. Se preguntó al banco (correo de
seguimiento del 2026-12-18, enviado a Ailyn) junto con: registro de la URL de notificación y
notificación de prueba sin pago, IP de origen de los avisos, y las preguntas pendientes del correo
del 2026-12-10. **Sin respuesta al cierre.**
