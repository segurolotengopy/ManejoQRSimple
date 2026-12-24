# 08 — Monitoreo externo del webhook bnbAviso

## Qué sondea y por qué así

Dos sondas independientes hacen un `GET` a la URL base del servicio `bnbAviso`
(Cloud Run, us-east1) y reportan a Healthchecks.io:

| Sonda | Dónde | Frecuencia | Chequeo en Healthchecks |
| :---- | :---- | :---- | :---- |
| Worker de Cloudflare (`tools/sondeo-bnb-aviso/`) | Cloudflare | cada 5 min | `bnb-aviso-cloudflare`: periodo 5 min, margen 15 min |
| Workflow `.github/workflows/bnb-aviso-sondeo.yml` | GitHub Actions | cada 15 min | `bnb-aviso-github`: periodo 15 min, margen 45 min |

Es sano cuando el servicio responde **404, sin cuerpo (0 bytes) y en menos de 30 s**.
Entonces la sonda llama al ping de éxito; en cualquier otro caso, a `<ping>/fail`.
Si la sonda misma deja de correr, Healthchecks avisa por silencio.

Solo `GET` y sin ruta: el servicio responde 404 sin cuerpo a todo lo que no sea el
`POST` de la ruta secreta, y no tiene ruta de salud. Un 404 vacío prueba que el
contenedor arranca y atiende. Las sondas no conocen ni usan la ruta secreta.

## Regla de incidente

- Una sonda caída = **sospecha**: se revisa la otra y el servicio.
- Las dos caídas = **incidente**.

## Qué NO cubre

- Que Firestore esté disponible o que el aviso se guarde.
- Que la ruta secreta funcione (validarla exigiría usar el secreto fuera de su ámbito).

## Pasos manuales de Andres

1. Crear cuenta gratuita en Healthchecks.io con aviso por correo, y dos chequeos:
   `cloudflare` (periodo 5 min, margen 15 min) y `github` (periodo 15 min, margen 45 min).
2. Crear cuenta gratuita en Cloudflare.
3. Cloudflare: cargar los secretos `URL_BASE` y `PING_CLOUDFLARE` y desplegar
   (ver `tools/sondeo-bnb-aviso/README.md`).
4. GitHub: crear el entorno `monitoreo` con los secretos `BNB_SONDEO_URL_BASE` (URL
   base del servicio) y `BNB_SONDEO_PING_GITHUB` (ping del chequeo `github`).
5. Verificar los límites gratuitos de ambos servicios en su documentación oficial y
   anotar la fecha.

## Prueba de punta a punta

1. Cambiar temporalmente `BNB_SONDEO_URL_BASE` a una URL inexistente y lanzar el
   workflow a mano: debe llegar el correo de falla de Healthchecks. Restaurar el secreto.
2. Pausar el chequeo (o desactivar la sonda): debe llegar la alerta de silencio al
   vencer el margen. Reactivar.
3. Con la URL real, el chequeo vuelve a verde.

## Estado al 2026-12-24

Las dos sondas reportan. Paso 1 de la prueba hecho: llegaron los correos DOWN y UP. Paso 2 (silencio) sin probar.

## Reversión

- `npx wrangler delete` en `tools/sondeo-bnb-aviso/` retira el Worker.
- Desactivar el workflow `Sondeo del aviso del BNB` o borrar el archivo.
- Pausar o borrar los chequeos en Healthchecks.
