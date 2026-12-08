import { createHash, timingSafeEqual } from 'node:crypto';

/** 43 caracteres base64url son 256 bits. */
const FORMATO_SECRETO = /^[A-Za-z0-9_-]{43,128}$/;

const huella = (texto: string): Buffer => createHash('sha256').update(texto).digest();

/** Compara la ruta entera en tiempo constante; sin secreto válido, nadie pasa. */
export function rutaAutorizada(ruta: string, secreto: string): boolean {
  if (!FORMATO_SECRETO.test(secreto)) {
    return false;
  }
  return timingSafeEqual(huella(ruta), huella(`/${secreto}/ReceiveNotification`));
}
