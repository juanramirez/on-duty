# Mejoras reutilizables en otros proyectos

Notas para llevar a un proyecto parecido lo que se hizo aquí (diciembre de 2026). Cada apartado dice qué se hizo, por qué, qué ficheros
mirar y las trampas en las que se cayó. Los nombres de fichero son los de este repo.

## 1. API keys personales y CLI como cliente del REST

**Qué:** el CLI deja de ejecutar el motor en local y pasa a llamar al servidor REST con una clave personal (`Authorization: Bearer od_...`).
El modo local sigue existiendo (`--local`, o `--month` sin subcomando).

**Servidor** (`lib/api-keys.js`, endpoints en `lib/server.js`)
- La clave es `od_` + 32 bytes aleatorios en base64url. Se muestra **una sola vez**; solo se guarda su SHA-256 (con 256 bits aleatorios basta un
  hash simple: no hay nada que forzar ni hace falta sal). El documento se guarda con el hash como id, así la autenticación es un `get` directo.
- Cada registro lleva `{id, uid, label, hint, createdAt}`. `hint` son los últimos 4 caracteres, para reconocer la clave en la lista. `id` es
  aparte del hash, para poder revocar sin exponer el hash.
- Máximo 5 claves por persona. `GET/POST /api/keys`, `DELETE /api/keys/:id`.
- **Una clave no puede gestionar claves, borrar la cuenta ni dar créditos** (403 con `code: 'login-required'`). Así una clave filtrada se
  revoca desde la web y no hace daño duradero: no puede crear otras claves para sobrevivir a su revocación.
- Las claves entran en la exportación de datos y se borran con la cuenta (RGPD).
- Colección cerrada a los navegadores en `firestore.rules`, con su test.
- El servidor distingue claves por el prefijo `od_`; todo lo demás va al verificador de tokens de siempre.

**CLI** (`lib/cli/`: `client.js`, `commands.js`, `credentials.js`, `local.js`; punto de entrada `lib/index.js`, `bin` en `package.json`)
- Subcomandos: `login`, `logout`, `credits`, `quote`, `generate`, `config get/put`.
- Credenciales en `~/.config/on-duty/credentials.json` con modo 600 (y carpeta 700); `ON_DUTY_URL` y `ON_DUTY_API_KEY` mandan sobre el fichero.
- **La clave solo viaja por https** (o a `localhost`); si no, el CLI se niega.
- `login` comprueba la clave contra el servidor antes de guardarla. Si no se pasa `--key`, la lee de la entrada estándar (sin eco en un terminal);
  `--key` queda en el historial de la shell.
- `generate` sondea el job una vez por segundo. El primer Ctrl+C lo cancela en el servidor y se queda con el mejor resultado hasta ese momento;
  el segundo sale ya.
- Los errores del servidor (401, 402, 409, 429, 422…) se traducen a frases que dicen qué hacer.
- `runCli` recibe de fuera todo lo que toca (streams, entorno, `fetch`, reloj, señales): por eso se prueba **contra un servidor real** en
  `test/cli.test.js` sin simular nada, incluido Ctrl+C.

**Web:** panel «Claves de API» (crear, listar, revocar); la clave nueva se enseña una vez y se oculta al cerrar el panel. Se pintan los nombres
con `textContent`, nunca con `innerHTML`.

**Trampas**
- `readline`: `rl.close()` emite `'close'` **de forma síncrona**. Si `close` también resuelve la promesa con `''`, hay que resolver con la línea
  *antes* de cerrar, o siempre sale vacío.
- Al probar un cambio de configuración con una sola persona, la validación pide al menos dos doctores: el test fallaba por eso, no por la clave.
- Tailwind se genera en `web/vendor`: tras añadir clases al HTML hay que ejecutar `npm run build:web` y commitear el resultado.
- Hay que **publicar `firestore.rules`** al desplegar, o la colección nueva queda sin proteger.

## 2. Los tests no deben reescribir los ficheros de configuración reales

**Síntoma:** después de pasar la suite, `config/algorithm.js` aparecía modificado (otro `populationSize`, otros pesos) y acabó colándose en un commit.

**Causa:** el almacén local guarda en `config/*.js`, y los tests de navegador que abrían el servidor sin `store` usaban ese almacén.

**Arreglo:** la carpeta pasa a ser un parámetro (`dir`, por defecto `config/`) de `loadFileConfig`, `getConfig`, `saveConfig` y `createLocalStore`.
Los tests usan una copia temporal (`copyConfigDir()` en `test/helpers.js`) y hay un test que comprueba que `config/` queda intacto.

**Trampas**
- La copia en `/tmp` necesita su propio `package.json` con `{"type": "module"}`; si no, Node lee los `.js` como CommonJS y falla con
  `Unexpected token 'export'`.
- Jest cachea los módulos ESM aunque cambie la query `?updated=…`: no se puede releer lo que se acaba de guardar. Se comprueba el fichero en disco.
- Comprobar siempre `git status` tras una ejecución completa: es la forma de enterarse de que un test escribe donde no debe.

## 3. Tests de navegador intermitentes («flaky»)

**Síntoma:** en la suite completa fallaban 1–5 tests de navegador por timeout, distintos cada vez; ejecutados solos, pasaban siempre.

**Diagnóstico:** correlación limpia con la duración: las ejecuciones de 43–50 s pasaban y las de 150–306 s fallaban. La máquina (7 GB) tenía el swap
lleno; `vmstat` mostraba 545 MB/s de lectura de disco y un 72 % de CPU en el kernel: thrashing. Con la memoria libre, todo volvía a la normalidad.
No era no determinismo del código, sino los tests de navegador compitiendo por memoria y CPU con los demás ficheros y con otros programas.
Matiz medido después: la suite en sí es ligera (pico de ~680 MB), así que la presión venía sobre todo de lo demás que había abierto en la máquina
(navegador, otras sesiones de Claude), no de la suite.

**Qué se hizo**
- `scripts/run-tests.mjs`: `npm test` ejecuta primero todo menos el navegador, en paralelo, y después el fichero de navegador **solo**.
  Con argumentos pasa directo a Jest (`npm test -- test/cli.test.js`). Además `npm run test:browser`.
- Timeout de `waitUntil` de 40 s a 90 s (el límite de Jest por test es 120 s). Es más margen, no un arreglo de la causa.

**Trampa grave: no llames `test.mjs` (ni `*.test.*`, `*.spec.*`) a un script que no es un test.** El patrón por defecto de Jest
(`**/?(*.)+(spec|test).?([mc])[jt]s?(x)`) recoge `scripts/test.mjs` como fichero de test. El script lanza Jest, Jest lo vuelve a ejecutar como
test en un worker, que lanza otro Jest, y así de forma recursiva: una bomba de procesos que llegó a 3 GB en 50 s y provocó que `systemd-oomd` matara
la sesión de Claude (dos veces). Se detectó viendo que había varios `jest.js` con los mismos argumentos dentro de **un solo** cgroup, y con un
`--require` que envolvía `child_process` para imprimir quién lanzaba `jest.js` (el stack decía `SourceTextModule.evaluate` desde `jest-runtime`).
Arreglo: el script se llama `scripts/run-tests.mjs` y `package.json` fija `"testMatch": ["<rootDir>/test/**/*.test.js"]`, así ningún fichero fuera
de `test/` puede volver a contar como test. Con el arreglo, la suite entera (19 ficheros, 185 tests, más 12 de navegador) pasa en ~70 s y su pico
de memoria es de unos 680 MB.

**El script no deja procesos huérfanos:** usa `spawn` y reenvía SIGINT/SIGTERM/SIGHUP a Jest. Con `spawnSync` (lo primero que se escribió), si
alguien mataba `npm test`, el Jest hijo seguía vivo con todos sus workers y los jobs que hubiera lanzado.

**Cómo diagnosticar algo parecido**
1. Guardar **la salida completa** de la suite en un fichero (no filtrar con `grep` en el mismo comando: se pierde el detalle del fallo).
2. Mirar si los tests que fallan cambian entre ejecuciones y si fallan solos. Mirar la duración total.
3. `free -m`, `swapon --show` y `vmstat -n 5` durante la ejecución: swap lleno, `bi` alto y `sy` alto indican thrashing.
4. No usar `pkill -f <texto>` desde el mismo comando que contiene ese texto: coincide con la propia shell y la mata. Tampoco `pkill -f jest`
   a ciegas si hay más de una sesión trabajando en la máquina: mata también las suites de las demás.
5. Para saber qué procesos son de **tu** ejecución, no filtrar `ps` por nombre (se cuelan los de otras sesiones): lanzarla con
   `systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=0 ...` y leer `cgroup.procs` de esa unidad. Además el tope de memoria protege
   al resto de la sesión si algo se desmanda.
6. Un `MemoryMax` que se alcanza no mata todo el cgroup, solo el proceso más grande: lo demás sigue vivo.

## Para llevarlo a otro proyecto, en orden

1. Los tests no escriben en la configuración real (apartado 2): es corto y evita sorpresas en commits.
2. `scripts/run-tests.mjs`, el timeout y el script `test:browser` (apartado 3): se copian tal cual si el proyecto usa Jest y un test de navegador.
3. API keys y CLI cliente (apartado 1): `lib/api-keys.js`, `lib/cli/*`, los backends de memoria y Firestore, las reglas, la UI y `test/apiKeys.test.js`,
   `test/cli.test.js`. Cambian las rutas del REST y las operaciones que una clave no puede hacer.
