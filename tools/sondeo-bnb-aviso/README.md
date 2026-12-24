# Sonda externa del webhook bnbAviso (Cloudflare Worker)

Cada 5 minutos hace un GET a la URL base del servicio `bnbAviso`. Es sano si responde
404, sin cuerpo y en menos de 30 s; entonces avisa a Healthchecks.io (`<ping>`), y si no,
a `<ping>/fail`. No es parte de los workspaces npm ni agrega dependencias al repositorio.

Contexto, regla de incidente y pruebas: `docs/Integraciones/bnb/08-monitoreo-externo.md`.

## Puesta en marcha (una vez, con Wrangler)

```bash
cd tools/sondeo-bnb-aviso
npx wrangler login
npx wrangler secret put URL_BASE         # URL base del servicio, pegada en el aviso interactivo
npx wrangler secret put PING_CLOUDFLARE  # URL de ping del chequeo "cloudflare" en Healthchecks
npx wrangler deploy
```

Los secretos viven solo en Cloudflare: nunca en archivos ni en el repositorio.

## Retiro

```bash
npx wrangler delete
```
