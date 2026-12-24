/**
 * Regla de la ventana deslizante del cupo por consumidor (docs/11 §4E).
 *
 * Es una función pura: el mock en memoria y el adaptador de Firestore la usan
 * tal cual, así que no pueden discrepar sobre quién entra y quién no.
 *
 * Se guardan las marcas de tiempo (no un contador con ventana fija): con una
 * ventana fija un consumidor podría gastar el tope al final de una ventana y
 * otra vez al principio de la siguiente, el doble del máximo en pocos segundos.
 */

export type DecisionDeCupo = {
  /** `true` si el pedido estaba dentro del cupo y su marca quedó anotada. */
  readonly dentro: boolean;
  /** Las marcas que hay que conservar: las de la ventana, más la nueva si entró. */
  readonly marcas: readonly number[];
};

/**
 * Decide si un pedido en `ahoraMs` entra, dadas las marcas anteriores.
 *
 * - Una marca exactamente a `ventanaMs` de distancia ya salió de la ventana.
 * - Un pedido rechazado **no** se anota: si no, quien insiste en bucle extendería
 *   su propio castigo y nunca volvería a entrar.
 * - Un valor no finito niega: ante la duda, no hay cupo.
 */
export function aplicarCupo(
  marcas: readonly number[],
  ahoraMs: number,
  ventanaMs: number,
  maximo: number,
): DecisionDeCupo {
  if (!Number.isFinite(ahoraMs) || !Number.isFinite(ventanaMs) || !Number.isFinite(maximo)) {
    return { dentro: false, marcas };
  }
  const recientes = marcas.filter((t) => t > ahoraMs - ventanaMs);
  if (recientes.length >= maximo) {
    return { dentro: false, marcas: recientes };
  }
  return { dentro: true, marcas: [...recientes, ahoraMs] };
}
