# Fase 2: créditos, topes y límites (diseño para leer con calma)

> **Estado (2026-11-29): programada en la rama `feat/credits-phase2`, sin fusionar ni desplegar.** Decisiones aceptadas el 2026-11-27.
> Hecho: fórmula de precio y topes en el servidor (`lib/pricing.js`, `lib/limits.js`), saldo y libro de movimientos con reserva/cobro/devolución
> (`lib/credits.js`, almacén en memoria y en Firestore), 402/409/429/400, límite de 30 minutos, concesión a mano para el dueño
> (`POST /api/admin/grant`, variable `ADMIN_UIDS`), y la pantalla (saldo, coste máximo, contador vivo, recibo, «Cómo se cobra»,
> «Mis movimientos»). Fecha del diseño: 2026-11-21; revisado el 2026-11-22.

## 1. Lo que ya has decidido

- Créditos que se pueden recargar; **cada ejecución cuesta créditos**.
- Mientras sea beta: **X créditos regalados y ya está**, sin precio tachado en créditos (revisado el 2026-11-22). Se usa el mecanismo
  definitivo de saldo, así también se prueba el caso «me he quedado sin créditos», que con un tope diario no se ejercitaría.
- **Pagas lo que se ha calculado** (decidido el 2026-11-23): si hay resultado, se cobra en proporción a las generaciones hechas, con un
  mínimo de 1 crédito, tanto si agota el límite como si se cancela o se estanca.
- **Se devuelve** si falla y no hay ningún resultado.
- El mínimo es 1 crédito y no 0,50, por redondear. Una ejecución que falla sin resultado no se cobra (se devuelve la reserva).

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

El mínimo es de 1 crédito por ejecución (también el precio máximo reservado nunca baja de 1: las ejecuciones «prueba» y «rápida» cuestan 1). En pantalla se muestran hasta dos decimales.

**Aviso de coherencia.** El tope de trabajo total de la sección 5 (3.000.000 evaluaciones) son ~50 minutos de CPU, y el tiempo máximo
es de 30. Las ejecuciones «larga» y «grande» se cortarían a los 30 minutos y se cobraría lo hecho. O se baja el tope de trabajo a
~1.500.000, o se sube el tiempo máximo, o se acepta ese corte. **Resuelto el 2026-11-27 (decisión 7): el tope baja a 1.500.000.** Las ejecuciones «larga» y «grande» de la tabla anterior quedan fuera del tope.

**Estados de una ejecución.** Para que no se pueda gastar dos veces el mismo saldo ni quedarse sin devolución, el saldo se mueve en
dos pasos y siempre dentro de una transacción de Firestore:

1. **Reserva** al arrancar: se descuenta el precio del saldo y se anota en el libro de movimientos como «reservado» (`jobId`).
2. **Liquidación** al terminar:
   - hay resultado (agotó las generaciones, se cancelaron o se estancó) → se cobra `max(1, precio × generaciones hechas / límite de
     generaciones)` y se **devuelve la diferencia** de la reserva (sección 3b);
   - falla, o se cancela antes de que haya ningún resultado → se **devuelve** toda la reserva.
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

**Revalidado el 2026-11-25 con la librería corregida** (la migración entre islas ya no rompe el elitismo): cuatro configuraciones
inventadas (6, 12 y 20 médicos, y 12 muy restringidos), 200 generaciones sin parada y simulando la parada después. Con 50
generaciones y 0,0005 la parada corta en las generaciones 111 a 142 en tres de los casos y no corta antes de 200 en el cuarto
(sigue mejorando); cuando corta, pierde entre 0,012 y 0,022 puntos de calidad del reparto (entre 1 y 2 puntos de 100). Con 20
generaciones corta demasiado pronto (pierde hasta 0,059) y con 75 casi nunca corta antes de 200. Se mantienen 50 y 0,0005. Son
una sola ejecución por caso y datos inventados; repetir con cuadrantes reales.

**Regla de cobro: pagas lo que has calculado (decidida el 2026-11-23).** Vale para cualquier ejecución con resultado, sea cual sea
el motivo de la parada (`stagnation`, `cancelled`, límite de tiempo o `generation-limit`). Se cobra `max(1, precio × generaciones hechas / límite de generaciones)`.
El precio es el de la fórmula, calculado con el límite de generaciones configurado. Ejemplos con la ejecución de 12 médicos
(3,04 créditos con las 500 generaciones):

| Ejecución | Generaciones | Cálculo | Se cobra |
| --- | --- | --- | --- |
| Se estanca pronto (la medida) | 57 de 500 | 3,04 × 57 / 500 = 0,35 | **1,00** (el mínimo) |
| Se estanca a mitad | 250 de 500 | 3,04 × 250 / 500 = 1,52 | **1,52** |
| Cancelada a mano en la 10 | 10 de 500 | 3,04 × 10 / 500 = 0,06 | **1,00** (el mínimo) |
| Agota el límite | 500 de 500 | precio completo | **3,04** |

Con el mínimo de 1, casi todas las ejecuciones que se estancan pronto cuestan 1 crédito: el saldo se mueve (con 10 créditos de
regalo, entre 3 y 10 ejecuciones según lo que tarden), se sigue premiando a quien termina antes y el caso «me he quedado sin créditos»
se ejercita. El mínimo (1 en lugar de 0,50) es un parámetro fácil de cambiar.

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
| `POST .../cancel`              | cancela                        | igual, y liquida (cobra lo calculado, o devuelve si no hay resultado)                                                                                                                               |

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
| **Trabajo total** (población × islas × generaciones) | ≤ 1.500.000 (decidido el 2026-11-27)                 | Es el tope que realmente acota el coste              |
| Tiempo máximo de una ejecución                       | 30 min, luego se cancela y se cobra lo hecho (proporcional)        | Ninguna ejecución se queda colgada                   |
| Ejecuciones por persona y hora                       | 10                                                   | Evita ráfagas                                        |

Todos los valores son propuestas: el **tope de trabajo total** es el importante; el resto se puede ajustar mirando el uso real.

## 6. Cambios en la pantalla

- El saldo junto al nombre de usuario («Créditos: 27»).
- Junto al botón de calcular: «Esta ejecución cuesta 2,6 créditos». Sin precio en euros ni tachado en la beta; queda la etiqueta
  general «Beta: créditos de regalo». Hoy la pantalla tacha el precio en euros: **esto cambia** (y con ello el test de navegador).
- Mensajes claros para 402 («No te quedan créditos»), 409 («Ya tienes un cálculo en marcha») y 429 («El servicio está ocupado, prueba en unos minutos»).
- Si se cancela, aviso de lo que se cobra: «Se han cobrado 1,52 créditos por las 250 generaciones calculadas».

### 6b. Las reglas de cobro tienen que estar claras (requisito)

La persona debe poder saber, **en cada momento**, qué se le cobrará y por qué. Cuatro sitios:

1. **Antes de calcular**, junto al botón: «Esta ejecución cuesta **como máximo 3,0 créditos**. Pagas lo que se calcula: si se detiene
   antes (porque no mejora o porque la cancelas) se cobra menos, con un mínimo de 1 crédito.» El máximo sale del servidor
   (`GET /api/quote`), no del navegador.
2. **Mientras calcula**, un contador vivo: «Llevas 57 de 500 generaciones: se cobrarían 1,0 créditos si se detuviera ahora.» Así
   cancelar es una decisión con el coste a la vista.
3. **Al terminar**, un recibo en una línea: «Se han cobrado 1,0 créditos: 57 de 500 generaciones (se detuvo porque ya no mejoraba;
   mínimo 1). Si hubiera fallado sin resultado, no se cobraría.» Y la misma línea en el historial de movimientos.
4. **Una página «Cómo se cobra»**, enlazada desde el botón de calcular y desde el saldo, con las reglas en lenguaje llano (borrador abajo).

Borrador del texto de la página:

> **Cómo se cobra**
> - Cada ejecución reserva su precio máximo y, al terminar, **solo se cobra lo que se ha calculado**: el precio por la parte de
>   generaciones realizadas sobre el límite que elegiste.
> - **Mínimo: 1 crédito** por ejecución con resultado.
> - Si la búsqueda **se detiene sola** porque ya no mejora, o **la cancelas**, pagas solo lo calculado. Lo que no se usa de la reserva
>   se te devuelve.
> - Si la ejecución **falla** y no hay ningún resultado, **no se cobra nada**.
> - Puedes ver cada cobro, con su motivo, en «Mis movimientos».
> - Durante la beta los créditos son un regalo y no se pueden comprar.

Cuando haya cobro con dinero real, la información de precio y condiciones antes de pagar puede tener requisitos legales propios
(consumo, IVA, desistimiento). Es una pregunta más para el asesor (`docs/preguntas-asesor.es.md` en el repo de WordPress); no la doy por
resuelta aquí.

## 7. Cómo se probaría

- `lib/pricing.js`: valores de la fórmula iguales a los de hoy (para no cambiar precios sin querer), mínimos por nivel y sublinealidad.
- Créditos con almacén en memoria: reserva, cobro, devolución, no gastar dos veces con dos peticiones a la vez, liquidar dos veces no duplica.
- Servidor: 402, 409, 429, topes (400), un fallo sin resultado devuelve, una cancelación con resultado cobra en proporción (con mínimo de 1), un estancamiento también, un trabajo de otra persona no se ve.
- Navegador: saldo visible, el máximo y el mínimo antes de calcular, el contador vivo, el recibo al terminar, la página «Cómo se cobra», mensajes de error.

## 8. Decisiones

**Aceptadas el 2026-11-27**, con las propuestas de este documento:

1. ~~¿1 crédito = 1 €?~~ **Decidido:** sí, 1 crédito = 1 €.
2. ~~¿Cuántos créditos de regalo al empezar?~~ **Decidido:** 10, y +5 a mano a quien lo pida.
3. ~~¿Tope de trabajo total?~~ **Decidido:** **1.500.000** mientras sea beta (antes se proponía 3.000.000).
4. ~~¿Una ejecución a la vez por persona, también para ti?~~ **Decidido:** sí, una a la vez, con una excepción de administrador para las pruebas.
5. ~~Tiempo máximo de una ejecución~~ **Decidido:** 30 minutos.
6. ~~¿Quién puede dar créditos a mano?~~ **Decidido:** solo el dueño del servicio (desde la consola de Firebase o un panel de administración).
7. ~~Tope de trabajo total frente a tiempo máximo~~ **Decidido:** se **baja el tope a 1.500.000** (ver el aviso de la sección 3): nadie paga un cálculo que se sabe que se va a cortar.
8. ~~Regla de cobro cuando se estanca~~ **Decidido (2026-11-23):** proporcional a las generaciones hechas, mínimo 1 crédito.
9. ~~Cobrar las canceladas~~ **Decidido (2026-11-23):** se cobran igual, en proporción a lo calculado, con mínimo de 1 crédito.

Pendiente: probarlo en Fly con una cuenta real antes de fusionar; revisar los precios de las tablas con el tope nuevo (las filas «larga» y «grande» de la sección 3 ya no caben en el tope de 1.500.000).

## 9. Qué NO incluye

Cobro con tarjeta, facturas, IVA, recargas automáticas, invitaciones desde la lista de espera (Fase 3) y el despliegue (Fase 4).
