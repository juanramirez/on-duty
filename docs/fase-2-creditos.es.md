# Fase 2: créditos, topes y límites (diseño para leer con calma)

> **Estado: solo diseño. No hay código de la Fase 2.** Está escrito para que lo leas tranquilo y marques lo que no te cuadre. Al final
> hay una lista corta de decisiones que necesito de ti. Fecha: 2026-11-21; revisado el 2026-11-22.

## 1. Lo que ya has decidido

- Créditos que se pueden recargar; **cada ejecución cuesta créditos**.
- Mientras sea beta: **X créditos regalados y ya está**, sin precio tachado en créditos (revisado el 2026-11-22). Se usa el mecanismo
  definitivo de saldo, así también se prueba el caso «me he quedado sin créditos», que con un tope diario no se ejercitaría.
- **Si hay resultado, se cobra el cálculo completo**, aunque se cancele a medias con un resultado parcial.
- **Se devuelve** si falla y no hay ningún resultado.
- **Si la búsqueda se detiene sola por estancamiento, no se cobra** (decidido el 2026-11-22; ver sección 3b).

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

**Unidad.** Propongo que **1 crédito = 1 €** y que el coste de una ejecución sea el de la fórmula actual. La pantalla enseña el coste
en créditos; las cifras en euros no aparecen en la beta.

**Escala (fórmula actual, nivel medio, calculada el 2026-11-22).** Tiempo de CPU a ~1 ms por evaluación, un núcleo:

| Ejecución                                          | Evaluaciones | CPU aprox. | Coste en créditos |
| -------------------------------------------------- | ------------ | ---------- | ----------------- |
| Prueba (300 ind. × 2 islas × 100 gen., 10 médicos) | 60 mil       | 1 min      | 0,70              |
| Rápida (500 × 2 × 200)                             | 200 mil      | 3 min      | 1,14              |
| Normal (1000 × 3 × 500, 10 médicos, 8 criterios)   | 1,5 millones | 25 min     | 2,55              |
| Referencia (idem con 12 criterios)                 | 1,5 millones | 25 min     | 3,00              |
| Larga (1000 × 3 × 1000, 15 médicos, 31 días)       | 3 millones   | 50 min     | 4,39              |
| Grande (2000 × 4 × 375, 30 médicos, 12 criterios)  | 3 millones   | 50 min     | 6,22              |

Hay un mínimo de 0,50 por ejecución. En pantalla se redondea a un decimal.

**Aviso de coherencia.** El tope de trabajo total de la sección 5 (3.000.000 evaluaciones) son ~50 minutos de CPU, y el tiempo máximo
es de 30. Las ejecuciones «larga» y «grande» se cortarían a los 30 minutos y se cobraría lo hecho. O se baja el tope de trabajo a
~1.500.000, o se sube el tiempo máximo, o se acepta ese corte. Está en las decisiones (7).

**Estados de una ejecución.** Para que no se pueda gastar dos veces el mismo saldo ni quedarse sin devolución, el saldo se mueve en
dos pasos y siempre dentro de una transacción de Firestore:

1. **Reserva** al arrancar: se descuenta el precio del saldo y se anota en el libro de movimientos como «reservado» (`jobId`).
2. **Liquidación** al terminar:
   - termina agotando las generaciones, o se cancela con al menos una generación calculada → el cobro queda firme;
   - termina porque la búsqueda **se estancó** (`stopReason: 'stagnation'`) → se **devuelve** la reserva (sección 3b);
   - falla, o se cancela antes de que haya ningún resultado → se **devuelve** la reserva.
3. Si el servidor se cae con ejecuciones en curso, al arrancar revisa las reservas que llevan más del tiempo máximo y las devuelve
   (no hay resultado que enseñar, porque los trabajos viven en memoria).

**Idempotencia.** La liquidación se identifica por `jobId`; ejecutarla dos veces no cobra ni devuelve dos veces.

**3b. Parada por estancamiento (ya implementada, `c798414`).** La búsqueda se detiene sola si la mejor puntuación no mejora más de
`stagnationEpsilon` (0,0005) en `stagnationGenerations` (50) generaciones, y solo cuando las restricciones duras se cumplen. Está
activada por defecto; con 0 generaciones se desactiva. Medido el 2026-11-22 con 12 médicos y 500 generaciones de límite:

| | Sin parada anticipada | Con parada por estancamiento |
| --- | --- | --- |
| Generaciones | 501 | 57 |
| Tiempo (un núcleo) | 28,8 min | 3,5 min |
| Puntuación final | 99,0287 | 99,0282 |

Se pierde 0,0005 puntos de los 0,034 que hay en juego (un 1,5 %) y se ahorra el 88 % del cálculo. Cada resultado dice por qué terminó
(`stopReason`: `generation-limit`, `stagnation`, `stop-score` o `cancelled`), y eso es lo que usa la liquidación.

**Consecuencia de la regla «si se estanca, no se cobra».** Es una decisión tuya. Quien más se beneficia es quien menos cálculo gasta, y
es probable que **la mayoría de las ejecuciones se detengan por estancamiento**; entonces casi nunca se cobraría y el saldo apenas
bajaría. Eso tiene dos efectos: los créditos de regalo duran mucho, y el caso «me he quedado sin créditos» casi no se ejercita. Si en
la práctica resulta que casi nada se cobra, la alternativa es cobrar menos en vez de nada, en proporción a las generaciones hechas (decisión 8).

**Datos (Firestore, solo el servidor; reglas de acceso denegadas a navegadores, como `userConfigs`).**

```
credits/{uid}                  { balance, updatedAt }
credits/{uid}/ledger/{jobId}   { type: 'grant' | 'job' | 'refund' | 'topup', amount, status: 'held' | 'charged' | 'refunded', month, createdAt }
```

El libro de movimientos es lo que permite explicar a una persona qué se le ha cobrado, y es lo que hay que borrar junto con el resto
de sus datos (se añade a «borrar mi cuenta»).

**Créditos de beta.** Al primer uso se regalan **X créditos** (propuesta: **10**, es decir, unas 4 ejecuciones normales, o unas 9 rápidas.
Alcanza para probar con calma y para hacer el cuadrante de varios meses, y a quien lo agote le sale el mensaje de «sin créditos»).
Sin recarga de verdad: un botón «pedir más» que te avisa a ti, y tú concedes +5 a mano. Cuántas personas lo piden y cuándo es dato
útil para fijar el precio. Es el espíritu de las invitaciones de la beta de Tuenti: un recurso finito que se reparte, no un precio
tachado. (Más adelante, las invitaciones desde la lista de espera, Fase 3, podrían llevar créditos.) **El cobro con dinero real no entra en la Fase 2**
(depende de lo que digan el asesor y el INSS; ver `docs/preguntas-asesor.es.md` en el repo de WordPress).

## 4. Qué cambia en la API

| Llamada                        | Antes                          | Después                                                                                                                                                                                |
| ------------------------------ | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/credits`             | no existe                      | `{balance, ledger: [últimos movimientos]}`                                                                                                                                             |
| `GET /api/quote?month=YYYY-MM` | no existe (el cliente calcula) | `{price, beta, balance, affordable}` con la **fórmula del servidor**                                                                                                                   |
| `POST /api/schedule-jobs`      | arranca                        | **402** si el saldo no llega; **409** si ya hay una ejecución en marcha de esa persona; **429** si el servidor está lleno; **400** si supera algún tope. Si va bien, reserva y arranca |
| `POST .../cancel`              | cancela                        | igual, y liquida (cobra o devuelve según haya resultado)                                                                                                                               |

La fórmula se mueve de `web/index.html` a `lib/pricing.js` (una sola copia, probada); la pantalla pide el precio al servidor en lugar de calcularlo.

## 5. Topes y límites (lo que protege el servidor)

| Qué                                                  | Propuesta                                            | Motivo                                               |
| ---------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------- |
| Ejecuciones a la vez por persona                     | **1**                                                | Pediste esto; evita saturar con una sola cuenta      |
| Ejecuciones a la vez en todo el servidor             | tantas como núcleos libres (p. ej. 2) y el resto 429 | Cada ejecución usa un proceso entero durante minutos |
| Población por isla                                   | ≤ 2.000                                              | Memoria y tiempo                                     |
| Islas                                                | ≤ 4                                                  | idem                                                 |
| Generaciones                                         | ≤ 1.000                                              | idem                                                 |
| Médicos                                              | ≤ 100 (ya está)                                      | ya existe                                            |
| **Trabajo total** (población × islas × generaciones) | ≤ 3.000.000                                          | Es el tope que realmente acota el coste              |
| Tiempo máximo de una ejecución                       | 30 min, luego se cancela y se cobra lo hecho         | Ninguna ejecución se queda colgada                   |
| Ejecuciones por persona y hora                       | 10                                                   | Evita ráfagas                                        |

Todos los valores son propuestas: el **tope de trabajo total** es el importante; el resto se puede ajustar mirando el uso real.

## 6. Cambios en la pantalla

- El saldo junto al nombre de usuario («Créditos: 27»).
- Junto al botón de calcular: «Esta ejecución cuesta 2,6 créditos». Sin precio en euros ni tachado en la beta; queda la etiqueta
  general «Beta: créditos de regalo». Hoy la pantalla tacha el precio en euros: **esto cambia** (y con ello el test de navegador).
- Mensajes claros para 402 («No te quedan créditos»), 409 («Ya tienes un cálculo en marcha») y 429 («El servicio está ocupado, prueba en unos minutos»).
- Si se cancela, aviso de lo que se cobra: «Se ha cobrado el cálculo porque ya había un resultado».

## 7. Cómo se probaría

- `lib/pricing.js`: valores de la fórmula iguales a los de hoy (para no cambiar precios sin querer), mínimos por nivel y sublinealidad.
- Créditos con almacén en memoria: reserva, cobro, devolución, no gastar dos veces con dos peticiones a la vez, liquidar dos veces no duplica.
- Servidor: 402, 409, 429, topes (400), un fallo sin resultado devuelve, una cancelación con resultado cobra, un trabajo de otra persona no se ve.
- Navegador: saldo visible, precio tachado en beta, mensajes de error.

## 8. Lo que necesito que decidas

1. **¿1 crédito = 1 €?** (Me parece lo más simple; si no, ¿qué relación?).
2. **¿Cuántos créditos de regalo** al empezar? (Propuesta: 10, y +5 a mano a quien lo pida.)
3. **¿Tope de trabajo total** de 3.000.000? ¿O prefieres uno más bajo mientras sea beta?
4. **¿Una ejecución a la vez por persona** también para ti? (Para pruebas puede estorbar; puede haber una excepción de administrador.)
5. **Tiempo máximo de 30 minutos**: ¿bien, o menos?
6. ¿Quién puede **dar créditos a mano** (solo tú, desde el panel o la consola de Firebase)?
7. **Tope de trabajo total frente a tiempo máximo** (ver el aviso de la sección 3): ¿bajo el tope a 1.500.000, subo el tiempo máximo
   a 60 minutos, o acepto que las ejecuciones largas se corten a los 30? (Recomiendo bajar el tope: nadie debería pagar un cálculo
   que sabemos que se va a cortar. Con la parada por estancamiento el riesgo baja mucho, porque la mayoría de las ejecuciones terminan
   en una fracción del tiempo, pero no desaparece.)
8. **Regla de cobro cuando se estanca.** Ahora: no se cobra. Alternativa: cobrar en proporción a las generaciones realizadas (con un
   mínimo de 0,50), que mantiene el saldo en movimiento y sigue premiando a quien termina antes. Revisar con datos reales de la beta.


## 9. Qué NO incluye

Cobro con tarjeta, facturas, IVA, recargas automáticas, invitaciones desde la lista de espera (Fase 3) y el despliegue (Fase 4).
