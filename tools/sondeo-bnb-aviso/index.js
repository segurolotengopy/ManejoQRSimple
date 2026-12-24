/* global fetch, AbortSignal, console */
// Sonda externa del webhook bnbAviso. Cloudflare Worker sin dependencias.
// Sano = GET a la URL base responde 404, sin cuerpo y en menos de 30 s.
// Nunca registra la URL ni el ping: solo código y tamaño.

const LIMITE_MS = 30000;

async function sondear(env) {
  let sano = false;
  try {
    const r = await fetch(env.URL_BASE, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(LIMITE_MS),
    });
    const cuerpo = await r.arrayBuffer();
    console.log(`Respuesta (código y bytes): ${r.status} ${cuerpo.byteLength}`);
    sano = r.status === 404 && cuerpo.byteLength === 0;
  } catch {
    console.log('Respuesta (código y bytes): 000 0');
  }
  const destino = sano ? env.PING_CLOUDFLARE : `${env.PING_CLOUDFLARE}/fail`;
  try {
    await fetch(destino, { signal: AbortSignal.timeout(LIMITE_MS) });
  } catch {
    console.log('No se pudo avisar a Healthchecks');
  }
  return sano;
}

export default {
  async scheduled(_evento, env, ctx) {
    ctx.waitUntil(sondear(env));
  },
};
