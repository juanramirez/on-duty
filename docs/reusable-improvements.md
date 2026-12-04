# Improvements reusable in other projects

Notes for taking to a similar project what was done here (December 2026). Each section says what was done, why, which files to look at
and the traps that were fallen into. The file names are those of this repo.

## 1. Personal API keys and the CLI as a client of the REST API

**What:** the CLI stops running the engine locally and calls the REST server with a personal key (`Authorization: Bearer od_...`).
Local mode still exists (`--local`, or `--month` without a subcommand).

**Server** (`lib/api-keys.js`, endpoints in `lib/server.js`)
- The key is `od_` + 32 random bytes in base64url. It is shown **only once**; only its SHA-256 is stored (with 256 random bits a plain
  hash is enough: there is nothing to brute-force and no salt is needed). The document is stored with the hash as its id, so authentication is a direct `get`.
- Each record carries `{id, uid, label, hint, createdAt}`. `hint` is the last 4 characters, to recognise the key in the list. `id` is
  separate from the hash, so a key can be revoked without exposing the hash.
- At most 5 keys per person. `GET/POST /api/keys`, `DELETE /api/keys/:id`.
- **A key cannot manage keys, delete the account or grant credits** (403 with `code: 'login-required'`). That way a leaked key is
  revoked from the web and does no lasting harm: it cannot create other keys to survive its revocation.
- Keys are included in the data export and deleted with the account (GDPR).
- Collection closed to browsers in `firestore.rules`, with its test.
- The server tells keys apart by the `od_` prefix; everything else goes to the usual token verifier.

**CLI** (`lib/cli/`: `client.js`, `commands.js`, `credentials.js`, `local.js`; entry point `lib/index.js`, `bin` in `package.json`)
- Subcommands: `login`, `logout`, `credits`, `quote`, `generate`, `config get/put`.
- Credentials in `~/.config/on-duty/credentials.json` with mode 600 (and folder 700); `ON_DUTY_URL` and `ON_DUTY_API_KEY` take precedence over the file.
- **The key only travels over https** (or to `localhost`); otherwise the CLI refuses.
- `login` checks the key against the server before saving it. If `--key` is not given, it reads it from standard input (no echo in a terminal);
  `--key` stays in the shell history.
- `generate` polls the job once per second. The first Ctrl+C cancels it on the server and keeps the best result up to that moment;
  the second exits straight away.
- Server errors (401, 402, 409, 429, 422…) are translated into sentences that say what to do.
- `runCli` receives from outside everything it touches (streams, environment, `fetch`, clock, signals): that is why it is tested **against a real server** in
  `test/cli.test.js` with nothing simulated, Ctrl+C included.

**Web:** an "API keys" panel (create, list, revoke); the new key is shown once and hidden when the panel is closed. Names are rendered
with `textContent`, never with `innerHTML`.

**Traps**
- `readline`: `rl.close()` emits `'close'` **synchronously**. If `close` also resolves the promise with `''`, you must resolve with the line
  *before* closing, or it always comes out empty.
- When testing a configuration change with a single person, validation asks for at least two doctors: the test failed because of that, not because of the key.
- Tailwind is generated into `web/vendor`: after adding classes to the HTML you must run `npm run build:web` and commit the result.
- You must **publish `firestore.rules`** when deploying, or the new collection is left unprotected.

## 2. Tests must not rewrite the real configuration files

**Symptom:** after the suite ran, `config/algorithm.js` appeared modified (a different `populationSize`, different weights) and ended up sneaking into a commit.

**Cause:** the local store saves to `config/*.js`, and the browser tests that opened the server without a `store` used that store.

**Fix:** the folder becomes a parameter (`dir`, `config/` by default) of `loadFileConfig`, `getConfig`, `saveConfig` and `createLocalStore`.
The tests use a temporary copy (`copyConfigDir()` in `test/helpers.js`) and a test checks that `config/` stays untouched.

**Traps**
- The copy in `/tmp` needs its own `package.json` with `{"type": "module"}`; otherwise Node reads the `.js` files as CommonJS and fails with
  `Unexpected token 'export'`.
- Jest caches ESM modules even if the `?updated=…` query changes: what was just saved cannot be re-read. Check the file on disk.
- Always check `git status` after a full run: it is how you find out that a test writes where it should not.

## 3. Flaky browser tests

**Symptom:** in the full suite 1–5 browser tests failed by timeout, different ones each time; run on their own, they always passed.

**Diagnosis:** a clean correlation with duration: the runs of 43–50 s passed and those of 150–306 s failed. The machine (7 GB) had its swap
full; `vmstat` showed 545 MB/s of disk reads and 72 % of CPU in the kernel: thrashing. With free memory, everything went back to normal.
It was not non-determinism in the code, but the browser tests competing for memory and CPU with the other files and with other programs.
A nuance measured later: the suite itself is light (peak of ~680 MB), so the pressure came mostly from everything else open on the machine
(browser, other Claude sessions), not from the suite.

**What was done**
- `scripts/run-tests.mjs`: `npm test` first runs everything except the browser, in parallel, and then the browser file **alone**.
  With arguments it passes straight to Jest (`npm test -- test/cli.test.js`). There is also `npm run test:browser`.
- `waitUntil` timeout from 40 s to 90 s (Jest's limit per test is 120 s). It is more margin, not a fix for the cause.

**Serious trap: do not call a script that is not a test `test.mjs` (or `*.test.*`, `*.spec.*`).** Jest's default pattern
(`**/?(*.)+(spec|test).?([mc])[jt]s?(x)`) picks up `scripts/test.mjs` as a test file. The script launches Jest, Jest runs it again as a
test in a worker, which launches another Jest, and so on recursively: a process bomb that reached 3 GB in 50 s and made `systemd-oomd` kill
the Claude session (twice). It was detected by seeing several `jest.js` with the same arguments inside **a single** cgroup, and with a
`--require` that wrapped `child_process` to print who was launching `jest.js` (the stack said `SourceTextModule.evaluate` from `jest-runtime`).
Fix: the script is called `scripts/run-tests.mjs` and `package.json` sets `"testMatch": ["<rootDir>/test/**/*.test.js"]`, so no file outside
`test/` can count as a test again. With the fix, the whole suite (19 files, 185 tests, plus 12 browser ones) passes in ~70 s and its memory peak
is about 680 MB.

**The script leaves no orphan processes:** it uses `spawn` and forwards SIGINT/SIGTERM/SIGHUP to Jest. With `spawnSync` (the first thing that was written), if
someone killed `npm test`, the child Jest stayed alive with all its workers and any jobs it had launched.

**How to diagnose something similar**
1. Save **the full output** of the suite to a file (do not filter with `grep` in the same command: the detail of the failure is lost).
2. Look at whether the failing tests change between runs and whether they fail alone. Look at the total duration.
3. `free -m`, `swapon --show` and `vmstat -n 5` during the run: full swap, high `bi` and high `sy` indicate thrashing.
4. Do not use `pkill -f <text>` from the same command that contains that text: it matches the shell itself and kills it. Nor `pkill -f jest`
   blindly if more than one session is working on the machine: it also kills the other sessions' suites.
5. To know which processes belong to **your** run, do not filter `ps` by name (other sessions' processes sneak in): launch it with
   `systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=0 ...` and read `cgroup.procs` of that unit. The memory cap also protects
   the rest of the session if something runs away.
6. A `MemoryMax` that is reached does not kill the whole cgroup, only the biggest process: the rest stays alive.

## To take it to another project, in order

1. Tests do not write to the real configuration (section 2): it is short and avoids surprises in commits.
2. `scripts/run-tests.mjs`, the timeout and the `test:browser` script (section 3): copied as they are if the project uses Jest and a browser test.
3. API keys and the client CLI (section 1): `lib/api-keys.js`, `lib/cli/*`, the memory and Firestore backends, the rules, the UI and `test/apiKeys.test.js`,
   `test/cli.test.js`. The REST routes and the operations a key cannot do change.
