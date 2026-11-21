import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from '../lib/server.js';

// The snap Chromium can only write to non-hidden folders of the home, hence the profile name.
// The webapp in a real browser (headless Chromium driven over the DevTools protocol). Skipped where there is no Chromium.
const CHROMIUM = ['/snap/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
const SLOW_WORKER = fileURLToPath(new URL('./fixtures/slow-worker.js', import.meta.url));
const describeIfBrowser = CHROMIUM ? describe : describe.skip;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

describeIfBrowser('the webapp in a browser', () => {
    let server, base, browser, profile, socket, nextId = 1;
    const pending = new Map();

    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, {resolve, reject});
        socket.send(JSON.stringify({id, method, params}));
    });

    // The value of an expression evaluated in the page
    const evaluate = async (expression) => {
        const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
    };

    const waitUntil = async (expression, what, timeout = 40000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (await evaluate(`Boolean(${expression})`)) return;
            await sleep(100);
        }
        throw new Error(`Timed out waiting for ${what}; ${expression}`);
    };

    const open = async (workerFile) => {
        if (server) await new Promise(resolve => server.close(resolve));
        server = createServer({workerFile});
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${server.address().port}`;
        await send('Page.navigate', {url: base});
        await waitUntil(`document.readyState === 'complete'`, 'the page to load');
        // English, so the texts below do not depend on the language of the machine
        await evaluate(`localStorage.setItem('lang', 'en')`);
        await send('Page.reload');
        await waitUntil(`document.readyState === 'complete' && document.querySelector('#generate-button')`, 'the page to reload');
    };

    beforeAll(async () => {
        profile = mkdtempSync(join(homedir(), 'onduty-browser-test-'));
        const port = 9300 + Math.floor(Math.random() * 500);
        browser = spawn(CHROMIUM, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--lang=en', 'about:blank'], {stdio: 'ignore'});

        let target;
        for (let i = 0; i < 100 && !target; i++) {
            await sleep(200);
            try {
                target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(item => item.type === 'page');
            } catch { /* the browser is not up yet */ }
        }
        if (!target) throw new Error('Chromium did not start');

        socket = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
        socket.onmessage = ({data}) => {
            const message = JSON.parse(data);
            if (message.id && pending.has(message.id)) {
                const {resolve, reject} = pending.get(message.id);
                pending.delete(message.id);
                message.error ? reject(new Error(message.error.message)) : resolve(message.result);
            }
        };
        await send('Runtime.enable');
        await send('Page.enable');
    }, 120000);

    afterAll(async () => {
        socket?.close();
        browser?.kill();
        if (server) await new Promise(resolve => server.close(resolve));
        await sleep(500);
        if (profile) rmSync(profile, {recursive: true, force: true});
    });

    it('crosses out the price in red and says it is free while it is a beta', async () => {
        await open();
        await waitUntil(`document.querySelector('#price-estimate') && !document.querySelector('#price-estimate').classList.contains('hidden')`, 'the price');

        const price = await evaluate(`({
            crossed: document.querySelector('#price-value').classList.contains('line-through'),
            cross: !document.querySelector('#price-cross').classList.contains('hidden'),
            note: document.querySelector('#price-beta').textContent
        })`);
        expect(price).toEqual({crossed: true, cross: true, note: 'Free during the beta'});
    }, 120000);

    it('shows a spinner and the time left while it calculates, and hides the spinner when it stops', async () => {
        await open(SLOW_WORKER);
        await evaluate(`document.querySelector('#generate-button').click()`);
        try {
            await waitUntil(`!document.querySelector('#progress-panel').classList.contains('hidden')`, 'the progress panel');
            // Spinner next to the title, and no estimate yet while the initial population is being created
            expect(await evaluate(`document.querySelector('#progress-title').previousElementSibling.id`)).toBe('progress-spinner');
            expect(await evaluate(`document.querySelector('#progress-spinner').classList.contains('hidden')`)).toBe(false);

            // Once the first evaluations are reported, the estimate does not wait for a whole generation
            await waitUntil(`/min left/.test(document.querySelector('#progress-eta').textContent)`, 'the time left', 40000);
            expect(await evaluate(`document.querySelector('#progress-eta').textContent`)).toMatch(/^About \d+ min left$/);

            await evaluate(`document.querySelector('#stop-button').click()`);
            await waitUntil(`document.querySelector('#progress-spinner').classList.contains('hidden')`, 'the spinner to hide');
            expect(await evaluate(`document.querySelector('#progress-eta').textContent`)).toBe('');
        } finally {
            // A failed expectation must not leave the job (and its process) running
            await evaluate(`document.querySelector('#stop-button').click()`).catch(() => {});
        }
    }, 120000);
});
