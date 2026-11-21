# Fase 2: créditos, topes y límites (diseño para leer con calma)

> **Estado: solo diseño. No hay código de la Fase 2.** Está escrito para que lo leas tranquilo y marques lo que no te cuadre. Al final
> hay una lista corta de decisiones que necesito de ti. Fecha: 2026-11-21.

## 1. Lo que ya has decidido

- Créditos que se pueden recargar; **cada ejecución cuesta créditos**.
- Mientras sea beta: gratis (el precio se enseña tachado en rojo). Por ahora «gratis» significa créditos regalados, no dinero.
- **Si hay resultado, se cobra el cálculo completo**, aunque se cancele a medias con un resultado parcial.
- **Se devuelve** solo si falla y no hay ningún resultado.

## 2. Qué cuesta realmente una ejecución

Medido hoy en este ordenador: **una evaluación de un calendario tarda ~1 ms** (tras la mejora de rendimiento; antes, 5 ms). Una ejecución
de referencia (1000 individuos × 3 islas × 500 generaciones = 1,5 millones de evaluaciones) son ~25 minutos de CPU de un núcleo.
El coste en euros de eso en Google Cloud es de céntimos (hay que **comprobarlo con la tarifa vigente** de Cloud Run, europe-southwest1;
no la cito de memoria), mucho menos que los 3 € que la fórmula pide para ese caso. Hay margen, pero con dos matices:

1. **La fórmula de precio es sublinear** (`precio = 3 € × complejidad^0,4`). El coste real es lineal en el trabajo. Una configuración
   enorme (10× el trabajo) cuesta 10× de CPU pero solo 2,5× de precio. Por eso hacen falta **topes** (sección 5): sin ellos, alguien
   podría pedir un cálculo cuyo coste supere lo que paga.
2. La fórmula vive hoy **solo en el navegador** (`estimatePrice` en `web/index.html`): el cliente podría mentir. Pasa al servidor.

## 3. Cómo funcionan los créditos

**Unidad.** Propongo que **1 crédito = 1 €** y que el precio de una ejecución sea el de la fórmula actual (de 0,50 € a unos 10 €).
Así el precio tachado de la beta ya es «el precio en créditos» y no hay que cambiar nada de la pantalla.

**Estados de una ejecución.** Para que no se pueda gastar dos veces el mismo saldo ni quedarse sin devolución, el saldo se mueve en
dos pasos y siempre dentro de una transacción de Firestore:

1. **Reserva** al arrancar: se descuenta el precio del saldo y se anota en el libro de movimientos como «reservado» (`jobId`).
2. **Liquidación** al terminar:
   - termina bien, o se cancela con al menos una generación calculada → el cobro queda firme;
   - falla, o se cancela antes de que haya ningún resultado → se **devuelve** la reserva.
3. Si el servidor se cae con ejecuciones en curso, al arrancar revisa las reservas que llevan más del tiempo máximo y las devuelve
   (no hay resultado que enseñar, porque los trabajos viven en memoria).

**Idempotencia.** La liquidación se identifica por `jobId`; ejecutarla dos veces no cobra ni devuelve dos veces.

**Datos (Firestore, solo el servidor; reglas de acceso denegadas a navegadores, como `userConfigs`).**

```
credits/{uid}                  { balance, updatedAt }
credits/{uid}/ledger/{jobId}   { type: 'grant' | 'job' | 'refund' | 'topup', amount, status: 'held' | 'charged' | 'refunded', month, createdAt }
```

El libro de movimientos es lo que permite explicar a una persona qué se le ha cobrado, y es lo que hay que borrar junto con el resto
de sus datos (se añade a «borrar mi cuenta»).

**Créditos de beta.** Al primer uso se regalan N créditos (propuesta: 30, unas 10 ejecuciones medianas). Sin recarga de verdad: un botón
«pedir más» que te avisa a ti, o recarga manual desde el panel de administración. **El cobro con dinero real no entra en la Fase 2**
(depende de lo que digan el asesor y el INSS; ver `docs/preguntas-asesor.es.md` en el repo de WordPress).

## 4. Qué cambia en la API

| Llamada | Antes | Después |
| --- | --- | --- |
| `GET /api/credits` | no existe | `{balance, ledger: [últimos movimientos]}` |
| `GET /api/quote?month=YYYY-MM` | no existe (el cliente calcula) | `{price, beta, balance, affordable}` con la **fórmula del servidor** |
| `POST /api/schedule-jobs` | arranca | **402** si el saldo no llega; **409** si ya hay una ejecución en marcha de esa persona; **429** si el servidor está lleno; **400** si supera algún tope. Si va bien, reserva y arranca |
| `POST .../cancel` | cancela | igual, y liquida (cobra o devuelve según haya resultado) |

La fórmula se mueve de `web/index.html` a `lib/pricing.js` (una sola copia, probada); la pantalla pide el precio al servidor en lugar de calcularlo.

## 5. Topes y límites (lo que protege el servidor)

| Qué | Propuesta | Motivo |
| --- | --- | --- |
| Ejecuciones a la vez por persona | **1** | Pediste esto; evita saturar con una sola cuenta |
| Ejecuciones a la vez en todo el servidor | tantas como núcleos libres (p. ej. 2) y el resto 429 | Cada ejecución usa un proceso entero durante minutos |
| Población por isla | ≤ 2.000 | Memoria y tiempo |
| Islas | ≤ 4 | idem |
| Generaciones | ≤ 1.000 | idem |
| Médicos | ≤ 100 (ya está) | ya existe |
| **Trabajo total** (población × islas × generaciones) | ≤ 3.000.000 | Es el tope que realmente acota el coste |
| Tiempo máximo de una ejecución | 30 min, luego se cancela y se cobra lo hecho | Ninguna ejecución se queda colgada |
| Ejecuciones por persona y hora | 10 | Evita ráfagas |

Todos los valores son propuestas: el **tope de trabajo total** es el importante; el resto se puede ajustar mirando el uso real.

## 6. Cambios en la pantalla

- El saldo junto al nombre de usuario («Créditos: 27»).
- El precio estimado sigue donde está; en beta, tachado y con «Gratis durante la beta», y debajo «Se descontarán X créditos (beta: regalados)».
- Mensajes claros para 402 («No te quedan créditos»), 409 («Ya tienes un cálculo en marcha») y 429 («El servicio está ocupado, prueba en unos minutos»).
- Si se cancela, aviso de lo que se cobra: «Se ha cobrado el cálculo porque ya había un resultado».

## 7. Cómo se probaría

- `lib/pricing.js`: valores de la fórmula iguales a los de hoy (para no cambiar precios sin querer), mínimos por nivel y sublinealidad.
- Créditos con almacén en memoria: reserva, cobro, devolución, no gastar dos veces con dos peticiones a la vez, liquidar dos veces no duplica.
- Servidor: 402, 409, 429, topes (400), un fallo sin resultado devuelve, una cancelación con resultado cobra, un trabajo de otra persona no se ve.
- Navegador: saldo visible, precio tachado en beta, mensajes de error.

## 8. Lo que necesito que decidas

1. **¿1 crédito = 1 €?** (Me parece lo más simple; si no, ¿qué relación?).
2. **¿Cuántos créditos de regalo** al empezar? (Propuesta: 30.)
3. **¿Tope de trabajo total** de 3.000.000? ¿O prefieres uno más bajo mientras sea beta?
4. **¿Una ejecución a la vez por persona** también para ti? (Para pruebas puede estorbar; puede haber una excepción de administrador.)
5. **Tiempo máximo de 30 minutos**: ¿bien, o menos?
6. ¿Quién puede **dar créditos a mano** (solo tú, desde el panel o la consola de Firebase)?

## 9. Qué NO incluye

Cobro con tarjeta, facturas, IVA, recargas automáticas, invitaciones desde la lista de espera (Fase 3) y el despliegue (Fase 4).
