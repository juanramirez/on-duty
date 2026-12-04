// `npm test`: everything but the browser tests, in parallel, and then the browser tests alone.
// The browser tests drive a real Chromium and wait on timers; run beside the CPU-heavy suites, on a machine short of memory they time out
// (they pass on their own). With arguments it is plain Jest, e.g. `npm test -- test/cli.test.js` or `npm test -- -t "API keys"`.
//
// If this process is stopped (Ctrl+C, a kill, the end of a session) Jest is stopped with it: a Jest left running in the background keeps
// its workers and every job they started, and a few of them together can exhaust the memory of the machine.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const jest = fileURLToPath(new URL('../node_modules/jest/bin/jest.js', import.meta.url));
let current = null;

const run = (args) => new Promise((resolve) => {
    current = spawn(process.execPath, [jest, ...args], {stdio: 'inherit', env: {...process.env, NODE_OPTIONS: '--experimental-vm-modules'}});
    current.on('exit', (code, signal) => resolve(signal ? 1 : code ?? 1));
});

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
        stopping = true;
        current?.kill(signal);
        setTimeout(() => process.exit(1), 5000).unref();     // Jest has not left in time: leave anyway
    });
}

const args = process.argv.slice(2);
let code;
if (args.length > 0) {
    code = await run(args);
} else {
    const unit = await run(['--testPathIgnorePatterns', 'browser\\.test\\.js']);
    code = stopping ? 1 : (await run(['test/browser.test.js'])) || unit;
}
process.exit(code);
