# Plan del `bnb-gateway`

Estado: **bloques 1 y 2 construidos en ramas locales (sin subir ni cablear); del 3 en adelante, pendientes.** Contexto (Andres): el ambiente de pruebas del BNB solo genera
QR, así que los pagos se prueban en producción apenas haya usuario y contraseña. Los de pruebas
todavía no se tienen.

## Monto pagado (brecha B13)

El `amount` que devuelve la lista es el del QR generado, no el pagado. Andres: un QR de monto fijo
no se puede editar al pagar; no se le pregunta al banco. **Se comprueba en la app en el primer
pago real**, antes de cobrar a clientes.

## Bloques (una rama y un PR cada uno)

1. **Dominio:** proveedor `bnb`, orígenes `api-bnb` y `watcher-bnb`, claves `bnb:<id>:<voucherId>`,
   tabla de origen de QR por proveedor en lugar del valor fijo de Baneco. Va después del PR 95,
   que toca los mismos archivos.
2. **Paquete `bnb-gateway`:** configuración (solo HTTPS), token, esquemas Zod que declaran solo lo
   que se usa, emitir, consultar, anular y listar; pruebas con los ejemplos del PDF sin credenciales.
3. **Composición y satélite:** un riel por proceso; barrera de producción para el BNB sin tocar la
   de Baneco; cierre del BNB atrasado 2 días.
4. **Prueba en producción:** scripts `prueba:*:bnb`, topes actuales (Bs 1 por QR, 10 QR), marca del
   emulador con el riel, guía de pruebas.
5. **Cambio obligatorio de credencial:** herramienta que genera la clave sin mostrarla. Correrla es
   irreversible y pide autorización.
6. **Hallazgos** tras la prueba.

## Cómo falla cerrado sin respuestas del banco

- Sin fila en la lista que coincida con `id` y `voucherId`, no hay detección.
- `statusId` 1 y 3: sin pago. 2: candidato. 4 u otro: respuesta inválida.
- Anular: siempre se consulta el estado después; si está pagado, la anulación falla.
- Monto: decimal en bolivianos; un tercer decimal se rechaza; si no coincide, `EN_REVISION`.
- Hora: se supone Bolivia solo para la prueba; una hora futura se rechaza.
- Vigencia máxima de un QR del BNB: 24 horas.
- Token: un rechazo no se reintenta; sin token (5xx, 408, 429) espera creciente y tope de 5; un
  token recién emitido y rechazado corta.
- `consultarCobro` busca en las listas de generación del día de vencimiento y los dos anteriores.

## Antes del primer pago

- La app del pagador debe mostrar el monto exacto; si no, no se paga.
- Probar si la app deja cambiar el monto.
- Gasto máximo con los topes por defecto: Bs 10. Comisiones del banco: desconocidas.

## Riesgo: http en el ambiente de test

El ambiente de TEST del BNB solo documenta `http://test.bnb.com.bo`: solo con `BNB_ENV=test` declarado se admite http hacia cualquier host, y las credenciales y el token viajan sin cifrar; se pidió HTTPS al banco. En `prod`, o sin la variable, se exige https salvo hacia `localhost`.

## Decisiones pendientes

Vigencia de 24 h en producción; rieles uno después del otro o a la vez (a la vez exige puertos y
consola propios); nombre público `api-bnb` en el contrato (docs/10); autorizar el cambio de
credencial; cuentas pagadoras y presupuesto. Recomendado: no pasar a producción sin respuesta sobre
anulación y zona horaria.
