import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createServer} from '../lib/server.js';
import {createCredits} from '../lib/credits.js';
import {createApiKeys} from '../lib/api-keys.js';
import {createMembers} from '../lib/members.js';
import {createContact} from '../lib/contact.js';
import {createCaptcha} from '../lib/captcha.js';
import {createLocalStore, createUserConfigStore} from '../lib/user-config-store.js';
import {createMemoryApiKeysBackend, createMemoryBackend, createMemoryContactBackend, createMemoryCreditsBackend, createMemoryMembersBackend} from '../lib/stores/memory.js';
import {AuthError} from '../lib/auth.js';
import {copyConfigDir, smallConfig} from './helpers.js';

// The snap Chromium can only write to non-hidden folders of the home, hence the profile name.
// The webapp in a real browser (headless Chromium driven over the DevTools protocol). Skipped where there is no Chromium.
const CHROMIUM = ['/snap/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
const SLOW_WORKER = fileURLToPath(new URL('./fixtures/slow-worker.js', import.meta.url));
const describeIfBrowser = CHROMIUM ? describe : describe.skip;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

describeIfBrowser('the webapp in a browser', () => {
    let server, base, browser, profile, socket, nextId = 1, configCopy;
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

    // Generous: on a machine short of memory the page can take a minute to react (Jest's own limit per test is 120 s)
    const waitUntil = async (expression, what, timeout = 90000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (await evaluate(`Boolean(${expression})`)) return;
            await sleep(100);
        }
        throw new Error(`Timed out waiting for ${what}; ${expression}`);
    };

    const open = async (options = {}) => {
        if (server) await new Promise(resolve => server.close(resolve));
        // Without a store of its own the server is the local one, which saves into config/*.js: here it saves into a copy
        server = createServer({store: createLocalStore({dir: pathToFileURL(`${configCopy}/`)}), ...options});
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${server.address().port}`;
        await send('Emulation.clearDeviceMetricsOverride');
        await send('Page.navigate', {url: base});
        await waitUntil(`document.readyState === 'complete'`, 'the page to load');
        // English, so the texts below do not depend on the language of the machine
        await evaluate(`localStorage.setItem('lang', 'en')`);
        await send('Page.reload');
        await waitUntil(`document.readyState === 'complete' && document.querySelector('#generate-button')`, 'the page to reload');
        // Firebase answers (nobody is signed in) a moment after the page loads: wait for it, or it lands in the middle of a test
        await waitUntil(`document.body.dataset.authReady === 'true'`, 'Firebase to answer');
    };

    beforeAll(async () => {
        configCopy = copyConfigDir();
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
        if (configCopy) rmSync(configCopy, {recursive: true, force: true});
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

    // The score is ~99.03 for nearly every schedule (the hard constraints own 99 of it), so the page also says whether they are met and how good the rest is
    it('shows the score with four decimals, whether the hard constraints are met and the quality of the distribution', async () => {
        await open({workerFile: SLOW_WORKER});
        await evaluate(`document.querySelector('#generate-button').click()`);
        try {
            await waitUntil(`document.querySelector('#score-value').textContent !== '-'`, 'the score', 90000);

            expect(await evaluate(`document.querySelector('#score-value').textContent`)).toBe('99.0285');
            expect(await evaluate(`document.querySelector('#score-detail').textContent`)).toBe('Hard constraints met · Distribution quality 83.8%');
        } finally {
            await evaluate(`document.querySelector('#stop-button').click()`).catch(() => {});
        }
    }, 120000);

    // Nobody signed in (the local service): the gear is the only place for the settings, and there is no person's button
    it('keeps the settings in the gear when nobody is signed in', async () => {
        await open();

        expect(await evaluate(`getComputedStyle(document.querySelector('#settings-menu')).display`)).not.toBe('none');
        expect(await evaluate(`document.querySelector('#api-panel').contains(document.querySelector('#lang-select'))`)).toBe(true);
        expect(await evaluate(`getComputedStyle(document.querySelector('#user-menu')).display`)).toBe('none');
        await evaluate(`document.querySelector('#api-toggle').click()`);
        expect(await evaluate(`getComputedStyle(document.querySelector('#api-panel')).display`)).not.toBe('none');
    }, 120000);

    // Red ring for the duties that break a hard constraint (even if they also break soft ones), yellow for the soft ones only, and a tooltip with the reasons
    it('rings the duties that break constraints and explains why on hover', async () => {
        await open({workerFile: SLOW_WORKER});
        await evaluate(`document.querySelector('#generate-button').click()`);
        try {
            await waitUntil(`document.querySelectorAll('#schedule-grid [data-tooltip-tone]').length === 2`, 'the rings');

            const rings = await evaluate(`[...document.querySelectorAll('#schedule-grid [data-tooltip-tone]')].map(node => ({tone: node.dataset.tooltipTone, ring: node.className.match(/ring-(red|amber)-\\d+/)[0], tooltip: node.dataset.tooltip}))`);
            expect(rings.map(({tone, ring}) => [tone, ring])).toEqual([['hard', 'ring-red-600'], ['soft', 'ring-amber-400']]);
            expect(rings[0].tooltip).toBe('Hard constraint broken: Doctor unavailable dates. Penalises assigning a doctor on dates they marked unavailable.\nSoft constraint not met: Avoid back-to-back duties. Penalises consecutive duties for the same doctor.');

            // The tooltip takes the colour of the constraint, with a text that can be read on it
            await evaluate(`document.querySelector('#schedule-grid [data-tooltip-tone=hard]').dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))`);
            const hard = await evaluate(`(() => { const tip = [...document.body.children].find(node => node.classList.contains('pointer-events-none')); return {display: tip.style.display, classes: tip.className}; })()`);
            expect(hard.display).toBe('block');
            expect(hard.classes).toMatch(/bg-red-700 text-white/);
            await evaluate(`document.querySelector('#schedule-grid [data-tooltip-tone=soft]').dispatchEvent(new MouseEvent('mouseover', {bubbles: true}))`);
            expect(await evaluate(`[...document.body.children].find(node => node.classList.contains('pointer-events-none')).className`)).toMatch(/bg-amber-200 text-slate-900/);
        } finally {
            await evaluate(`document.querySelector('#stop-button').click()`).catch(() => {});
        }
    }, 120000);

    // The service is by invitation: nothing but the login and registration screen is shown until the person is a member
    describe('behind registration', () => {
        let members;
        const withRegistration = async () => {
            members = createMembers({backend: createMemoryMembersBackend(), adminUids: ['root']});
            const auth = {authenticate: async (req) => {
                const match = String(req.headers.authorization ?? '').match(/^Bearer token-(\w+)$/);
                if (!match) throw new AuthError('Authentication required');
                return {uid: match[1], email: `${match[1]}@example.com`};
            }};
            const store = createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => smallConfig([['dflt', 'Default'], ['dflt2', 'Default Two']])});
            await open({auth, store, members});
        };
        const visible = (id) => evaluate(`!document.querySelector('${id}').classList.contains('hidden')`);
        const signInAs = (uid) => evaluate(`currentUser = {getIdToken: async () => 'token-${uid}', email: '${uid}@example.com'}`);

        const text = (id) => evaluate(`document.querySelector('${id}').textContent`);

        it('shows only the landing to someone who is not signed in: the photo, the mark, the name and a card', async () => {
            await withRegistration();
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the landing');

            expect(await visible('#app-content')).toBe(false);
            expect(await evaluate(`getComputedStyle(document.querySelector('header')).display`)).toBe('none');
            expect(await evaluate(`document.documentElement.hasAttribute('data-login-required')`)).toBe(true);
            expect(await text('#gate-brand')).toBe('On-duty');
            expect(await evaluate(`document.title`)).toBe('On-duty');
            expect(await text('#gate-badge')).toBe('beta');
            expect(await text('#gate-tagline')).toBe('Automatic hospital on\u2011call schedule generator');      // (a non-breaking hyphen: "on-call" is not split across lines)
            expect(await visible('#gate-badge')).toBe(true);
            // The name is centred in the landing; the badge sits to its right, with its top at the top of the line of text
            const layout = await evaluate(`(() => {
                const rect = (id) => document.querySelector(id).getBoundingClientRect();
                const brand = rect('#gate-brand'), badge = rect('#gate-badge'), tagline = rect('#gate-tagline'), page = document.documentElement.clientWidth;
                const text = document.createRange(); text.selectNodeContents(document.querySelector('#gate-brand'));
                const glyphs = text.getBoundingClientRect();
                return {nameOffCentre: Math.round(Math.abs((glyphs.left + glyphs.right) / 2 - page / 2)), badgeRightOfName: badge.left >= glyphs.right, topGap: Math.round(badge.top - brand.top), badgeHeight: Math.round(badge.height), brandHeight: Math.round(brand.height)};
            })()`);
            expect(layout.nameOffCentre).toBeLessThanOrEqual(8);        // (the page's scroll bar, if any, shifts the middle a little)
            expect(layout.badgeRightOfName).toBe(true);
            expect(layout.topGap).toBeGreaterThanOrEqual(0);
            expect(layout.topGap).toBeLessThanOrEqual(10);
            expect(layout.badgeHeight).toBeLessThan(layout.brandHeight / 1.5);
            expect(await evaluate(`document.querySelector('#gate-token').placeholder`)).toBe('Invitation code');
            expect(await text('#gate-title')).toBe('Entry by invitation only');
            expect(await visible('#gate-code-form')).toBe(true);
            expect(await visible('#gate-signin')).toBe(false);
            // A moderate space between the code box and the button, 16 px (the hint line only takes room when it has something to say)
            expect(await evaluate(`Math.round(document.querySelector('#gate-continue').getBoundingClientRect().top - document.querySelector('#gate-token').getBoundingClientRect().bottom)`)).toBe(16);

            // The logo: the mark of the landing and the icon of the page
            expect(await evaluate(`fetch('/vendor/logo.svg').then(response => response.headers.get('content-type'))`)).toBe('image/svg+xml');
            expect(await evaluate(`document.querySelector('link[rel=icon]').getAttribute('href')`)).toBe('/vendor/logo.svg');
            expect(await evaluate(`document.querySelector('#gate-logo').getBoundingClientRect().width`)).toBe(56);
            // The inline logo of the landing draws the same as the file of the icon and the header (it is the same drawing, animated)
            expect(await evaluate(`fetch('/vendor/logo.svg').then(response => response.text()).then(file => { const trace = document.querySelector('#gate-logo .logo-trace').getAttribute('d'); return file.includes('d="' + trace + '"') && file.includes('fill="#b91c1c"') && file.includes('viewBox="0 0 64 64"'); })`)).toBe(true);
            // A blurred photo of a hospital behind it, which is really served
            expect(await visible('#page-backdrop')).toBe(true);
            expect(await evaluate(`getComputedStyle(document.querySelector('#page-backdrop > div')).filter`)).toMatch(/blur\(6px\)/);
            expect(await evaluate(`fetch('/vendor/hospital.jpg').then(response => response.headers.get('content-type'))`)).toBe('image/jpeg');
            expect(await evaluate(`new Promise(resolve => { const image = new Image(); image.onload = () => resolve(image.naturalWidth); image.onerror = () => resolve(0); image.src = '/vendor/hospital.jpg'; })`)).toBeGreaterThan(1000);
            // Texts over the photo: dark, with a light halo
            expect(await evaluate(`getComputedStyle(document.querySelector('#gate-brand')).color`)).toBe('rgb(31, 41, 51)');
            // The tagline is the smallest text over the photo: bold, near black and with a thick halo
            expect(await evaluate(`getComputedStyle(document.querySelector('#gate-tagline')).color`)).toBe('rgb(15, 23, 42)');
            expect(await evaluate(`getComputedStyle(document.querySelector('#gate-tagline')).fontWeight`)).toBe('600');
            expect(await evaluate(`getComputedStyle(document.querySelector('#gate-tagline')).textShadow.split(/, (?=rgba?\\()/).length`)).toBeGreaterThanOrEqual(4);
            expect(await evaluate(`getComputedStyle(document.querySelector('#gate-brand')).textShadow`)).not.toBe('none');

            // A normal window (the browser of the tests is small)
            await send('Emulation.setDeviceMetricsOverride', {width: 1100, height: 900, deviceScaleFactor: 1, mobile: false});
            // The pulse line of the logo sweeps for ever, like a monitor: the mask that hides and shows the trace never stops moving, and it
            // is a loop without a seam (two copies of the gradient, shifted by exactly one width of the logo)
            const sweep = `getComputedStyle(document.querySelector('#logo-defs .logo-sweep'))`;
            expect(await evaluate(`${sweep}.animationName`)).toBe('logo-sweep');
            expect(await evaluate(`${sweep}.animationIterationCount`)).toBe('infinite');
            expect(await evaluate(`${sweep}.animationTimingFunction`)).toBe('linear');
            const first = await evaluate(`${sweep}.transform`);
            await waitUntil(`${sweep}.transform !== ${JSON.stringify(first)}`, 'the pulse line to move');
            expect(await evaluate(`[...document.querySelectorAll('#logo-defs .logo-sweep rect')].map(rect => rect.getAttribute('x') + ':' + rect.getAttribute('width')).join(' ')`)).toBe('-64:64 0:64');
            expect(await evaluate(`document.querySelector('#gate-logo').viewBox.baseVal.width`)).toBe(64);
            // The mask is drawn from outside the landing, so that the header can use it too
            expect(await evaluate(`['#gate-logo', '#brand-logo'].map(id => document.querySelector(id + ' .logo-trace').getAttribute('mask'))`)).toEqual(['url(#logo-mask)', 'url(#logo-mask)']);
            // There is no separate pulse line any more
            expect(await evaluate(`document.querySelector('#gate-ecg')`)).toBeNull();
            expect(await evaluate(`document.documentElement.scrollHeight <= document.documentElement.clientHeight`)).toBe(true);

            // "I already have an account": the ways to sign in, and back
            await evaluate(`[...document.querySelectorAll('#gate-links button')].find(button => button.textContent === 'I already have an account').click()`);
            expect(await visible('#gate-signin')).toBe(true);
            expect(await visible('#gate-google')).toBe(true);
            // The Google button carries Google's mark, as the header's sign-in does, and its label is still there
            expect(await evaluate(`[document.querySelectorAll('#gate-google svg path').length, document.querySelector('#gate-google-label').textContent]`)).toEqual([4, 'Continue with Google']);
            expect(await visible('#gate-code-form')).toBe(false);
            expect(await text('#gate-title')).toBe('Sign in with the account you registered with:');
            await evaluate(`[...document.querySelectorAll('#gate-links button')].find(button => button.textContent === 'I have an invitation').click()`);
            expect(await visible('#gate-code-form')).toBe(true);

            // A request for an invitation is an email to the owner
            expect(await evaluate(`document.querySelector('#gate-links a').getAttribute('href')`)).toMatch(/^mailto:.+subject=On-duty%20invitation/);
        }, 120000);

        // The author's page: a form that sends what is written to the owner's email (and keeps it), or the email itself without the form
        it("lets the author's page send a message, in the language of the page, and offers the email when the server has no form", async () => {
            const backend = createMemoryContactBackend();
            const mails = [];
            await open({contact: createContact({backend, captcha: createCaptcha({generate: () => 'K7M2A'}), mailer: {send: async mail => { mails.push(mail); }}})});
            await send('Page.navigate', {url: `${base}/story?lang=es`});
            await waitUntil(`document.readyState === 'complete' && !document.querySelector('#story-form').classList.contains('hidden')`, 'the form');
            expect(await evaluate(`document.querySelector('#story-send').textContent`)).toBe('Enviar');
            expect(await evaluate(`document.querySelector('#story-mail-box').classList.contains('hidden')`)).toBe(true);

            // Nothing written: it says so and sends nothing
            await evaluate(`document.querySelector('#story-form').requestSubmit()`);
            await waitUntil(`document.querySelector('#story-status').textContent === 'Escribe primero un mensaje.'`, 'the warning');
            expect(mails).toEqual([]);

            // Written but without the characters of the image: it asks for them, and sends nothing
            await waitUntil(`document.querySelector('#story-captcha-image').getAttribute('src')`, 'the image');
            expect(await evaluate(`document.querySelector('#story-captcha-label').textContent`)).toBe('Escribe los caracteres de la imagen');
            await evaluate(`document.querySelector('#story-name').value = 'Ana'; document.querySelector('#story-email').value = 'ana@example.com'; document.querySelector('#story-message').value = 'Me encanta On-duty'; document.querySelector('#story-form').requestSubmit()`);
            await waitUntil(`document.querySelector('#story-status').textContent === 'Escribe los caracteres de la imagen.'`, 'the request for the characters');
            expect(mails).toEqual([]);

            // Wrong characters: it says so, nothing is sent and a new image comes (a wrong answer spends the image)
            const before = await evaluate(`document.querySelector('#story-captcha-image').getAttribute('src')`);
            await evaluate(`document.querySelector('#story-captcha-text').value = 'AAAAA'; document.querySelector('#story-form').requestSubmit()`);
            await waitUntil(`document.querySelector('#story-status').textContent === 'Los caracteres no coinciden. Prueba con la imagen nueva.'`, 'the refusal');
            await waitUntil(`document.querySelector('#story-captcha-image').getAttribute('src') !== ${JSON.stringify(before)}`, 'a new image');
            expect(mails).toEqual([]);
            expect(await evaluate(`document.querySelector('#story-message').value`)).toBe('Me encanta On-duty');       // what was written stays

            // The right characters: it is sent, kept, emailed with the sender to answer to, and the form is cleared with a thanks
            await evaluate(`document.querySelector('#story-captcha-text').value = 'k7m2a'; document.querySelector('#story-form').requestSubmit()`);
            await waitUntil(`document.querySelector('#story-status').textContent === '¡Gracias! Tu mensaje ha llegado.'`, 'the thanks');
            expect(await evaluate(`document.querySelector('#story-message').value`)).toBe('');
            await waitUntil(`document.querySelector('#story-captcha-text').value === ''`, 'the characters to be cleared');      // each image is good once
            expect(await backend.list()).toEqual([expect.objectContaining({name: 'Ana', email: 'ana@example.com', message: 'Me encanta On-duty', emailed: true})]);
            expect(mails).toEqual([expect.objectContaining({replyTo: 'ana@example.com'})]);

            // Without the form on the server (local use): the author's email, ready to write
            await open();
            await send('Page.navigate', {url: `${base}/story?lang=en`});
            await waitUntil(`document.readyState === 'complete' && !document.querySelector('#story-mail-box').classList.contains('hidden')`, 'the email');
            expect(await evaluate(`document.querySelector('#story-form').classList.contains('hidden')`)).toBe(true);
            expect(await evaluate(`document.querySelector('#story-mail').getAttribute('href')`)).toMatch(/^mailto:juan\.ramirez\.ruiz@gmail\.com\?subject=On-duty%20Feedback/);
        }, 120000);

        // The language: ?lang= in the address (for the visit), then what the person chose in the selector, then the browser's, then English
        it('speaks English if the browser does, Spanish if it does or if the address or the person says so, and a link does not stick', async () => {
            await withRegistration();
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the landing');
            const userAgent = await evaluate(`navigator.userAgent`);
            const visit = async (path, acceptLanguage, {keepChoice = false, keepVisit = false} = {}) => {
                await send('Emulation.setUserAgentOverride', {userAgent, acceptLanguage});
                if (!keepChoice) await evaluate(`localStorage.removeItem('lang')`);
                if (!keepVisit) await evaluate(`sessionStorage.removeItem('langVisit')`);
                await send('Page.navigate', {url: `${base}${path}`});
                await waitUntil(`document.readyState === 'complete' && document.body.dataset.authReady === 'true' && document.querySelector('#gate-title').textContent`, 'the landing');
                return {title: await text('#gate-title'), html: await evaluate(`document.documentElement.lang`), search: await evaluate(`location.search`), chosen: await evaluate(`localStorage.getItem('lang')`), brand: await text('#gate-brand'), docTitle: await evaluate(`document.title`)};
            };
            const english = 'Entry by invitation only', spanish = 'Acceso exclusivo por invitación';
            try {
                // the browser decides: English whatever else it speaks, Spanish for a Spanish one
                // (the name of the app follows the language too: the same name in both languages)
                expect(await visit('/', 'fr-FR,fr')).toMatchObject({title: english, html: 'en', chosen: null, brand: 'On-duty', docTitle: 'On-duty'});
                expect(await text('#about-label')).toBe('About On-duty');
                expect(await visit('/', 'en-US')).toMatchObject({title: english, html: 'en'});
                expect(await visit('/', 'es-ES,es')).toMatchObject({title: spanish, html: 'es', brand: 'On-duty', docTitle: 'On-duty'});
                expect(await text('#about-label')).toBe('Sobre On-duty');
                // lang=es in the address gives Spanish to an English browser for the visit (reloads included), taken off the address...
                expect(await visit('/?lang=es', 'en-US')).toEqual({title: spanish, html: 'es', search: '', chosen: null, brand: 'On-duty', docTitle: 'On-duty'});
                // (the "About" button leads to the author's page, and takes the visit's language with it; the coffee is there, not here)
                expect(await evaluate(`[document.querySelector('#about-link').getAttribute('href'), Boolean(document.querySelector('#coffee-link'))]`)).toEqual(['/story?lang=es', false]);
                expect(await visit('/', 'en-US', {keepVisit: true})).toMatchObject({title: spanish});
                // ...and it does not stick: a later visit, without the link, is in the browser's language again
                expect(await visit('/', 'en-US')).toMatchObject({title: english, html: 'en', chosen: null});
                // lang=en gives English to a Spanish browser for the visit, and the browser's language is back after it
                expect(await visit('/?lang=en', 'es-ES')).toEqual({title: english, html: 'en', search: '', chosen: null, brand: 'On-duty', docTitle: 'On-duty'});
                expect(await visit('/', 'es-ES')).toMatchObject({title: spanish});
                // what the person chooses with the selector does stay, and beats the browser's
                await evaluate(`localStorage.setItem('lang', 'es')`);
                expect(await visit('/', 'en-US', {keepChoice: true})).toMatchObject({title: spanish, chosen: 'es'});
                // the selector: it keeps the choice and ends the visit's ?lang=
                await visit('/?lang=es', 'en-US');
                await evaluate(`document.querySelector('#lang-select').value = 'en'; document.querySelector('#lang-select').dispatchEvent(new Event('change'))`);
                await waitUntil(`document.readyState === 'complete' && document.body.dataset.authReady === 'true' && document.querySelector('#gate-title').textContent === ${JSON.stringify(english)}`, 'the page to reload in English');
                expect(await evaluate(`[localStorage.getItem('lang'), sessionStorage.getItem('langVisit')]`)).toEqual(['en', null]);
                // a language we do not have is ignored, and the address keeps its other parameters
                expect(await visit('/?lang=fr', 'en-US')).toMatchObject({title: english, chosen: null, search: ''});
                expect(await visit('/?lang=es&x=1', 'en-US')).toMatchObject({title: spanish, search: '?x=1'});
                // together with an invitation: both are taken off the address and the code is kept
                const {token} = await members.createInvitation('root', {label: 'Ana'});
                expect(await visit(`/?lang=es&invite=${token}`, 'en-US')).toMatchObject({title: 'Invitación aceptada. Crea tu cuenta con:', search: ''});

                // The account keeps only what the person chose: never the language of the browser or of a link
                await visit('/?lang=es', 'en-US');
                expect(await evaluate(`Object.keys(prefsToSave())`)).toEqual(['apiEndpoint', 'weekStart']);
                await visit('/', 'es-ES');
                expect(await evaluate(`Object.keys(prefsToSave())`)).toEqual(['apiEndpoint', 'weekStart']);
                await evaluate(`localStorage.setItem('lang', 'en')`);
                expect(await evaluate(`prefsToSave().lang`)).toBe('en');
                // An API address saved while trying the app locally must not follow the account to the website
                expect(await evaluate(`apiEndpointFor('http://localhost:3000') === location.origin`)).toBe(true);
            } finally {
                await send('Emulation.setUserAgentOverride', {userAgent, acceptLanguage: 'en-US'});
            }
        }, 120000);

        // Choosing a language in the selector keeps it in the account too: otherwise the account's older language flipped the page back on load
        it('keeps in the account the language chosen in the selector', async () => {
            await withRegistration();
            await members.redeem('ana', (await members.createInvitation('root', {label: 'Ana'})).token);
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the landing');
            await evaluate(`sessionStorage.clear(); localStorage.setItem('lang', 'en')`);
            await send('Page.navigate', {url: `${base}/`});
            await waitUntil(`document.readyState === 'complete' && document.body.dataset.authReady === 'true'`, 'the page');
            await evaluate(`window.savedPrefs = null; cloudPrefs.save = async (prefs) => { window.savedPrefs = prefs; }; accountLang = 'es'`);
            await evaluate(`handleAuthState({getIdToken: async () => 'token-ana', email: 'ana@example.com', displayName: 'Ana Pérez', photoURL: ''})`);
            await evaluate(`chooseLanguage('en')`);
            expect(await evaluate(`[window.savedPrefs, accountLang, localStorage.getItem('lang')]`)).toEqual([{lang: 'en'}, 'en', 'en']);
        }, 120000);

        // A link that asks for a language other than the one the person had: offer to keep it in the account (signed in only)
        it('asks whether to keep in the account the language that a link asked for, when the account does not keep it', async () => {
            await withRegistration();
            await members.redeem('ana', (await members.createInvitation('root', {label: 'Ana'})).token);
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the landing');
            const spanishQuestion = '¿Quieres cambiar las preferencias de tu cuenta para que la interfaz siempre salga en español?';
            const shown = () => evaluate(`!document.querySelector('#lang-prompt').classList.contains('hidden')`);
            const arrive = async (query) => {
                await evaluate(`sessionStorage.clear(); localStorage.setItem('lang', 'en')`);       // an English browser, as the other tests have it
                await send('Page.navigate', {url: `${base}/${query}`});
                await waitUntil(`document.readyState === 'complete' && document.body.dataset.authReady === 'true'`, 'the page');
                // what is saved in the account goes to a variable, and the account has no language yet
                await evaluate(`window.savedPrefs = null; cloudPrefs.save = async (prefs) => { window.savedPrefs = prefs; }; accountLang = null`);
            };
            const signIn = () => evaluate(`handleAuthState({getIdToken: async () => 'token-ana', email: 'ana@example.com', displayName: 'Ana Pérez', photoURL: ''})`);

            // Spanish asked for an English browser: the question, in Spanish, with its two answers
            await arrive('?lang=es');
            expect(await shown()).toBe(false);                      // on the landing nobody has an account to change
            await signIn();
            await waitUntil(`!document.querySelector('#lang-prompt').classList.contains('hidden')`, 'the question');
            expect(await text('#lang-prompt-text')).toBe(spanishQuestion);
            expect(await evaluate(`[document.querySelector('#lang-prompt-yes').textContent, document.querySelector('#lang-prompt-no').textContent]`)).toEqual(['Sí, siempre', 'Ahora no']);

            // "Not now": it goes away and does not come back in this visit, and nothing is saved
            await evaluate(`document.querySelector('#lang-prompt-no').click()`);
            expect(await shown()).toBe(false);
            await evaluate(`maybeAskLanguage()`);
            expect(await shown()).toBe(false);
            expect(await evaluate(`[window.savedPrefs, localStorage.getItem('lang')]`)).toEqual([null, 'en']);

            // "Yes, always": the account keeps Spanish, it is now the person's choice, and the visit's link is no longer needed
            await evaluate(`sessionStorage.removeItem('langPromptDismissed'); maybeAskLanguage()`);
            expect(await shown()).toBe(true);
            await evaluate(`document.querySelector('#lang-prompt-yes').click()`);
            await waitUntil(`document.querySelector('#lang-prompt').classList.contains('hidden')`, 'the question to go');
            expect(await evaluate(`[window.savedPrefs, localStorage.getItem('lang'), sessionStorage.getItem('langVisit'), accountLang]`)).toEqual([{lang: 'es'}, 'es', null, 'es']);

            // If the account cannot be changed, it says so, the choice is not left half done and the question stays
            await arrive('?lang=es');
            await evaluate(`cloudPrefs.save = async () => { throw new Error('No se pudo guardar'); }`);
            await signIn();
            await waitUntil(`!document.querySelector('#lang-prompt').classList.contains('hidden')`, 'the question');
            await evaluate(`document.querySelector('#lang-prompt-yes').click()`);
            await waitUntil(`document.querySelector('#message').textContent.includes('No se pudo guardar')`, 'the error');
            expect(await shown()).toBe(true);
            expect(await evaluate(`localStorage.getItem('lang')`)).toBe('en');

            // The question also comes when the link asks for the browser's own language, if the account does not keep it
            await arrive('?lang=en');
            await signIn();
            await waitUntil(`!document.querySelector('#lang-prompt').classList.contains('hidden')`, 'the question');
            // No question when the account already keeps what the link asks for
            await arrive('?lang=es');
            await evaluate(`accountLang = 'es'`);
            await signIn();
            await evaluate(`accountLang = 'es'; maybeAskLanguage()`);
            expect(await shown()).toBe(false);
            // ...and none without a link at all
            await arrive('');
            await signIn();
            expect(await shown()).toBe(false);
        }, 120000);

        it('a code that is not good stays on the code, and says why', async () => {
            await withRegistration();
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the landing');
            await evaluate(`document.querySelector('#gate-token').value = 'inv_made-up'; document.querySelector('#gate-continue').click()`);
            await waitUntil(`!document.querySelector('#gate-error').classList.contains('hidden')`, 'the error');

            expect(await text('#gate-error')).toBe('This invitation is not valid.');
            expect(await visible('#gate-code-form')).toBe(true);
            expect(await visible('#gate-signin')).toBe(false);
        }, 120000);

        it('a good code moves on to creating the account, and the code is kept for after the login', async () => {
            await withRegistration();
            const {token} = await members.createInvitation('root', {label: 'Ana'});
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the landing');
            await evaluate(`document.querySelector('#gate-token').value = ${JSON.stringify(token)}`);
            await evaluate(`document.querySelector('#gate-continue').click()`);
            await waitUntil(`!document.querySelector('#gate-signin').classList.contains('hidden')`, 'the sign-in step');

            expect(await text('#gate-title')).toBe('Invitation accepted. Create your account with:');
            expect(await evaluate(`localStorage.getItem('onDutyInvite')`)).toBe(token);
            await evaluate(`[...document.querySelectorAll('#gate-links button')].find(button => button.textContent === 'Use another code').click()`);
            expect(await visible('#gate-code-form')).toBe(true);
            expect(await evaluate(`localStorage.getItem('onDutyInvite')`)).toBeNull();
        }, 120000);

        it('opens at the account step with the code of the link, and registers once signed in', async () => {
            await withRegistration();
            const {token} = await members.createInvitation('root', {label: 'Ana'});
            await send('Page.navigate', {url: `${base}/?invite=${token}`});
            await waitUntil(`document.readyState === 'complete' && document.querySelector('#gate-signin') && !document.querySelector('#gate-signin').classList.contains('hidden')`, 'the account step');

            expect(await evaluate(`location.search`)).toBe('');
            expect(await text('#gate-title')).toBe('Invitation accepted. Create your account with:');

            await signInAs('ana');
            await evaluate(`showGate()`);
            expect(await text('#gate-continue')).toBe('Register');
            expect(await evaluate(`document.querySelector('#gate-token').value`)).toBe(token);
            await evaluate(`document.querySelector('#gate-continue').click()`);
            await waitUntil(`document.querySelector('#gate').classList.contains('hidden')`, 'the landing to close');

            expect(await visible('#app-content')).toBe(true);
            expect(await evaluate(`getComputedStyle(document.querySelector('#app-content')).display !== 'none' && getComputedStyle(document.querySelector('header')).display !== 'none'`)).toBe(true);
            expect(await evaluate(`document.documentElement.hasAttribute('data-login-required')`)).toBe(false);
            expect(await visible('#page-backdrop')).toBe(true);            // the photo stays: it is the background of the whole page, and the app sits in cards over it
            expect(await members.isMember('ana')).toBe(true);
            expect(await evaluate(`localStorage.getItem('onDutyInvite')`)).toBeNull();
        }, 120000);

        it('says why when the code does not work for someone who is signed in, and keeps them out', async () => {
            await withRegistration();
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the landing');
            await signInAs('bob');
            await evaluate(`showGate(); document.querySelector('#gate-token').value = 'inv_made-up'; document.querySelector('#gate-continue').click()`);
            await waitUntil(`!document.querySelector('#gate-error').classList.contains('hidden')`, 'the error');

            expect(await text('#gate-error')).toBe('That invitation is not valid.');
            expect(await visible('#app-content')).toBe(false);
            expect(await members.isMember('bob')).toBe(false);
        }, 120000);

        it('tells a member with a quota how many invitations they will have left after creating one', async () => {
            await withRegistration();
            await members.redeem('ana', (await members.createInvitation('root', {label: 'Ana', grants: 3})).token);
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the login screen');
            await signInAs('ana');
            await evaluate(`request('/api/me').then(info => { me = info; hideGate(); renderInviteQuota(); })`);
            await waitUntil(`document.querySelector('#invites-after').textContent`, 'the notice');
            expect(await evaluate(`document.querySelector('#invites-after').textContent`)).toBe('After creating it you will have 2 left.');

            await evaluate(`document.querySelector('#invites-panel').open = true`);
            await waitUntil(`document.querySelector('#invites-list').textContent.includes('No invitations yet.')`, 'the list');
            await evaluate(`document.querySelector('#invites-name').value = 'Bob'; document.querySelector('#invites-create').click()`);
            await waitUntil(`document.querySelector('#invites-after').textContent.includes('1 left')`, 'the notice to change');
            expect(await evaluate(`document.querySelector('#invites-after').textContent`)).toBe('After creating it you will have 1 left.');
        }, 120000);

        // Regression: opened, the Invitations box was wider than the settings menu that holds it (a long link, members with their quota inputs)
        it('keeps the open invitations panel inside the account menu', async () => {
            await withRegistration();
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the login screen');
            await signInAs('root');
            await evaluate(`request('/api/me').then(info => { me = info; hideGate(); renderInviteQuota(); })`);
            await waitUntil(`!document.querySelector('#invites-panel').classList.contains('hidden')`, 'the invitations panel');
            await evaluate(`document.querySelector('#user-menu').classList.remove('hidden'); document.querySelector('#signout-container').classList.remove('hidden'); document.querySelector('#user-toggle').click(); document.querySelector('#invites-panel').open = true`);
            await waitUntil(`document.querySelector('#invites-list').textContent.includes('No invitations yet.')`, 'the list');
            await evaluate(`document.querySelector('#invites-name').value = 'A person with quite a long name to make the row wide'; document.querySelector('#invites-create').click()`);
            await waitUntil(`!document.querySelector('#invites-new').classList.contains('hidden')`, 'the link');
            await waitUntil(`document.querySelector('#members-list').children.length > 0`, 'the members');

            // Inside the menu that holds it (its padding included), and the page gets no horizontal scroll because of it
            const edges = await evaluate(`(() => {
                const inner = document.querySelector('#user-panel').getBoundingClientRect();
                const limit = inner.right - parseFloat(getComputedStyle(document.querySelector('#user-panel')).paddingRight);
                const sticking = [...document.querySelectorAll('#signout-container *')].filter(node => node.getClientRects().length > 0)
                    .filter(node => node.getBoundingClientRect().right > limit + 0.5).map(node => node.id || node.tagName);
                const scrolls = document.documentElement.scrollWidth > document.documentElement.clientWidth ? ['page scrolls sideways'] : [];
                return [...sticking, ...scrolls];
            })()`);
            expect(edges).toEqual([]);
        }, 120000);

        // The person is a button (avatar, first name, arrow) that opens their account menu, with the settings of the app: it replaces the gear
        it('shows the person as a button with their avatar and name, that opens the account menu', async () => {
            await withRegistration();
            await members.redeem('ana', (await members.createInvitation('root', {label: 'Ana'})).token);
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the landing');
            await evaluate(`handleAuthState({getIdToken: async () => 'token-ana', email: 'ana@example.com', displayName: 'Ana Pérez', photoURL: ''})`);
            await waitUntil(`!document.querySelector('#user-menu').classList.contains('hidden')`, 'the user button');

            // The logo of the header: 32 px (a bit bigger than the O of the name; it was 56, and 28 before that), the same drawing as the file, and its pulse line sweeps too
            expect(await evaluate(`document.querySelector('#brand-logo').getBoundingClientRect().width`)).toBe(32);
            expect(await evaluate(`fetch('/vendor/logo.svg').then(response => response.text()).then(file => file.includes('d="' + document.querySelector('#brand-logo .logo-trace').getAttribute('d') + '"'))`)).toBe(true);
            expect(await evaluate(`getComputedStyle(document.querySelector('#logo-defs .logo-sweep')).animationName`)).toBe('logo-sweep');
            // The name next to it looks like the landing's (mixed case, bold, dark) and is in proportion to the logo (30 px)
            expect(await text('#brand-name')).toBe('On-duty');
            expect(await evaluate(`(() => { const style = getComputedStyle(document.querySelector('#brand-name')); return [style.fontSize, style.fontWeight, style.textTransform, style.color, style.fontFamily === getComputedStyle(document.querySelector('#gate-brand')).fontFamily]; })()`)).toEqual(['30px', '700', 'none', 'rgb(31, 41, 51)', true]);
            // ...with the version badge hanging off its right, smaller than the landing's and with its top at the top of the line
            const headerBadge = await evaluate(`(() => {
                const badge = document.querySelector('#version-badge').getBoundingClientRect(), brand = document.querySelector('#brand-name').getBoundingClientRect();
                const text = document.createRange(); text.selectNodeContents(document.querySelector('#brand-name'));
                return {label: document.querySelector('#version-badge').textContent, size: getComputedStyle(document.querySelector('#version-badge')).fontSize, landingSize: getComputedStyle(document.querySelector('#gate-badge')).fontSize, rightOfName: badge.left >= text.getBoundingClientRect().right, topGap: Math.round(badge.top - brand.top)};
            })()`);
            expect(headerBadge).toMatchObject({label: 'beta', size: '10px', landingSize: '12px', rightOfName: true});
            expect(headerBadge.topGap).toBeGreaterThanOrEqual(0);
            expect(headerBadge.topGap).toBeLessThanOrEqual(10);

            expect(await evaluate(`document.querySelector('#user-toggle').tagName`)).toBe('BUTTON');
            expect(await evaluate(`document.querySelector('#user-toggle').textContent.replace(/\\s+/g, ' ').trim()`)).toBe('AP Ana');
            expect(await evaluate(`!document.querySelector('#user-initials').classList.contains('hidden')`)).toBe(true);
            expect(await evaluate(`document.querySelector('#user-toggle').getAttribute('aria-expanded')`)).toBe('false');
            expect(await evaluate(`document.querySelector('#user-toggle').contains(document.querySelector('#user-name')) && document.querySelector('#user-toggle').contains(document.querySelector('#user-avatar'))`)).toBe(true);
            expect(await evaluate(`document.querySelector('#user-panel').classList.contains('hidden')`)).toBe(true);

            // It opens the account menu (settings, sign out, export, API keys...)
            await evaluate(`document.querySelector('#user-toggle').click()`);
            expect(await evaluate(`document.querySelector('#user-panel').classList.contains('hidden')`)).toBe(false);
            expect(await evaluate(`document.querySelector('#user-toggle').getAttribute('aria-expanded')`)).toBe('true');
            expect(await evaluate(`document.querySelector('#user-panel').contains(document.querySelector('#signout-button'))`)).toBe(true);
            expect(await evaluate(`document.querySelector('#user-panel').contains(document.querySelector('#keys-panel'))`)).toBe(true);
            expect(await evaluate(`document.querySelector('#api-panel').contains(document.querySelector('#signout-button'))`)).toBe(false);

            // One button for everything: the gear is gone and the settings of the app are in the account menu
            expect(await evaluate(`getComputedStyle(document.querySelector('#settings-menu')).display`)).toBe('none');
            expect(await evaluate(`['#api-input', '#lang-select', '#week-start-select'].map(id => document.querySelector('#user-panel').contains(document.querySelector(id)))`)).toEqual([true, true, true]);
            expect(await evaluate(`document.querySelector('#api-panel').contains(document.querySelector('#lang-select'))`)).toBe(false);
            // The button is in the colour of the accent, like Cartabón's, and shows only the first name
            expect(await evaluate(`(() => { const style = getComputedStyle(document.querySelector('#user-toggle')); return [style.backgroundColor, style.color]; })()`)).toEqual(['rgb(185, 28, 28)', 'rgb(255, 255, 255)']);
            // A click outside, or Escape, closes the menu
            await evaluate(`document.body.click()`);
            expect(await evaluate(`document.querySelector('#user-panel').classList.contains('hidden')`)).toBe(true);
            await evaluate(`document.querySelector('#user-toggle').click(); document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))`);
            expect(await evaluate(`document.querySelector('#user-panel').classList.contains('hidden')`)).toBe(true);
        }, 120000);

        // Google's photo is the avatar; the initials only while it loads and if it cannot (it asks for the photo without a Referer, which
        // Google's servers need now and then)
        it('shows the photo as the avatar, and the initials only when it cannot load', async () => {
            await withRegistration();
            await members.redeem('ana', (await members.createInvitation('root', {label: 'Ana'})).token);
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the landing');
            const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
            const enter = (photoURL) => evaluate(`handleAuthState({getIdToken: async () => 'token-ana', email: 'ana@example.com', displayName: 'Ana Pérez', photoURL: ${JSON.stringify(photoURL)}})`);
            const shown = () => evaluate(`({avatar: !document.querySelector('#user-avatar').classList.contains('hidden'), initials: !document.querySelector('#user-initials').classList.contains('hidden')})`);

            await enter(png);
            await waitUntil(`!document.querySelector('#user-avatar').classList.contains('hidden')`, 'the photo');
            expect(await shown()).toEqual({avatar: true, initials: false});
            expect(await evaluate(`document.querySelector('#user-avatar').referrerPolicy`)).toBe('no-referrer');

            // A photo that cannot be loaded (after its retry), or none at all: the initials
            await enter('http://127.0.0.1:1/nobody.png');
            await waitUntil(`!document.querySelector('#user-initials').classList.contains('hidden')`, 'the initials');
            expect(await shown()).toEqual({avatar: false, initials: true});
            await sleep(2200);
            expect(await shown()).toEqual({avatar: false, initials: true});
            await enter('');
            expect(await shown()).toEqual({avatar: false, initials: true});
            expect(await text('#user-initials')).toBe('AP');
        }, 120000);

        it('lets an administrator create an invitation and shows its link once', async () => {
            await withRegistration();
            await waitUntil(`!document.querySelector('#gate').classList.contains('hidden')`, 'the login screen');
            await signInAs('root');
            await evaluate(`request('/api/me').then(info => { me = info; hideGate(); renderInviteQuota(); })`);
            await waitUntil(`!document.querySelector('#invites-panel').classList.contains('hidden')`, 'the invitations panel');
            await evaluate(`document.querySelector('#invites-panel').open = true`);
            await waitUntil(`document.querySelector('#invites-list').textContent.includes('No invitations yet.')`, 'the list');

            await evaluate(`document.querySelector('#invites-name').value = 'Cat'; document.querySelector('#invites-grants').value = '2'; document.querySelector('#invites-create').click()`);
            await waitUntil(`!document.querySelector('#invites-new').classList.contains('hidden')`, 'the link');

            const link = await evaluate(`document.querySelector('#invites-new-value').textContent`);
            expect(link).toMatch(/\?invite=inv_/);
            await waitUntil(`document.querySelector('#invites-list').textContent.includes('Cat')`, 'the list to be refreshed');
            expect(await evaluate(`document.querySelector('#invites-list').textContent`)).toBe('Cat · pendingRevoke');
            const token = decodeURIComponent(link.split('?invite=')[1]);
            expect(await members.check(token)).toMatchObject({valid: true});

            expect(await evaluate(`document.querySelector('#invites-after').textContent`)).toBe('As an administrator you have no limit: creating it does not use anything up.');

            // Closing the panel hides the link that was shown
            await evaluate(`document.querySelector('#invites-panel').open = false`);
            await waitUntil(`document.querySelector('#invites-new').classList.contains('hidden')`, 'the link to be hidden');
        }, 120000);
    });

    // Nobody can do Wednesdays: the server knows before calculating, and the page says so and offers to go ahead anyway
    describe('when the hard constraints cannot be met', () => {
        const impossibleStore = () => {
            const config = smallConfig([['zed', 'Zed Zane'], ['yan', 'Yan Young']]);
            config.doctors.forEach(doctor => { doctor.notAvailableWeekdays = ['Wed']; });
            config.algorithm.hardConstraintKeys = ['commonNotConsecutiveWeekdays', 'personalNotAvailableDates', 'personalNotAvailableWeekdays'];
            return createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => config});
        };

        it('warns where, without starting a calculation, and "Calculate anyway" starts it', async () => {
            await open({workerFile: SLOW_WORKER, store: impossibleStore()});
            await evaluate(`document.querySelector('#generate-button').click()`);
            try {
                await waitUntil(`!document.querySelector('#infeasible-panel').classList.contains('hidden')`, 'the warning');

                expect(await evaluate(`document.querySelector('#infeasible-title').textContent`)).toBe('The hard constraints cannot all be met');
                expect(await evaluate(`document.querySelector('#infeasible-details').textContent`)).toMatch(/Nobody can be on duty on .*Wednesday/);
                expect(await evaluate(`document.querySelector('#generate-anyway-button').textContent`)).toBe('Calculate anyway');
                // Nothing was started
                expect(await evaluate(`document.querySelector('#progress-panel').classList.contains('hidden')`)).toBe(true);

                await evaluate(`document.querySelector('#generate-anyway-button').click()`);
                await waitUntil(`!document.querySelector('#progress-panel').classList.contains('hidden')`, 'the calculation to start');
                expect(await evaluate(`document.querySelector('#infeasible-panel').classList.contains('hidden')`)).toBe(true);
            } finally {
                await evaluate(`document.querySelector('#stop-button').click()`).catch(() => {});
            }
        }, 120000);

        it('can be closed without calculating', async () => {
            await open({workerFile: SLOW_WORKER, store: impossibleStore()});
            await evaluate(`document.querySelector('#generate-button').click()`);
            await waitUntil(`!document.querySelector('#infeasible-panel').classList.contains('hidden')`, 'the warning');
            await evaluate(`document.querySelector('#infeasible-close-button').click()`);

            expect(await evaluate(`document.querySelector('#infeasible-panel').classList.contains('hidden')`)).toBe(true);
            expect(await evaluate(`document.querySelector('#progress-panel').classList.contains('hidden')`)).toBe(true);
        }, 120000);
    });

    // Two doctors can never meet the rule against consecutive duty days (a weekend and the Monday after need three): say so when saving
    it('warns when it saves two doctors with the consecutive-days rule on', async () => {
        const config = smallConfig([['zed', 'Zed Zane'], ['yan', 'Yan Young']]);
        config.algorithm.hardConstraintKeys = ['commonNotConsecutiveWeekdays'];
        await open({store: createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => config})});
        await waitUntil(`document.querySelector('.algorithm-field')`, 'the configuration form');

        await evaluate(`(() => { const field = document.querySelector('.algorithm-field'); field.value = Number(field.value) + 1; field.dispatchEvent(new Event('input', {bubbles: true})); })()`);
        await waitUntil(`!document.querySelector('#save-config').disabled`, 'the save button');
        await evaluate(`document.querySelector('#save-config').click()`);
        await waitUntil(`/at least three different doctors/.test(document.querySelector('#message').textContent)`, 'the warning');

        expect(await evaluate(`document.querySelector('#message').className`)).toContain('bg-amber-50');
    }, 120000);

    it('shows a spinner and the time left while it calculates, and hides the spinner when it stops', async () => {
        await open({workerFile: SLOW_WORKER});
        await evaluate(`document.querySelector('#generate-button').click()`);
        try {
            await waitUntil(`!document.querySelector('#progress-panel').classList.contains('hidden')`, 'the progress panel');
            // Spinner next to the title, and no estimate yet while the initial population is being created
            expect(await evaluate(`document.querySelector('#progress-title').previousElementSibling.id`)).toBe('progress-spinner');
            expect(await evaluate(`document.querySelector('#progress-spinner').classList.contains('hidden')`)).toBe(false);

            // Once the first evaluations are reported, the estimate does not wait for a whole generation
            await waitUntil(`/min left/.test(document.querySelector('#progress-eta').textContent)`, 'the time left', 90000);
            expect(await evaluate(`document.querySelector('#progress-eta').textContent`)).toMatch(/^About \d+ min left$/);

            await evaluate(`document.querySelector('#stop-button').click()`);
            await waitUntil(`document.querySelector('#progress-spinner').classList.contains('hidden')`, 'the spinner to hide');
            expect(await evaluate(`document.querySelector('#progress-eta').textContent`)).toBe('');
        } finally {
            // A failed expectation must not leave the job (and its process) running
            await evaluate(`document.querySelector('#stop-button').click()`).catch(() => {});
        }
    }, 120000);

    // The server with log-in (tokens are "token-<uid>") and a person whose sign-in is stood in for: Firebase itself cannot run here
    describe('the data of the person who is signed in', () => {
        let backend;
        const signedIn = async (serverOptions = {}) => {
            backend = createMemoryBackend();
            const auth = {authenticate: async (req) => {
                const match = String(req.headers.authorization ?? '').match(/^Bearer token-(\w+)$/);
                if (!match) throw new AuthError('Authentication required');
                return {uid: match[1]};
            }};
            const store = createUserConfigStore({backend, loadDefaults: async () => smallConfig([['dflt', 'Default'], ['dflt2', 'Default Two']])});
            await store.save('ann', smallConfig([['zoe', 'Zoe'], ['zed', 'Zed']]));
            backend.seedFolder('ann', {settings: {prefs: {lang: 'en'}}, schedules: [{id: 's1', month: '2026-12', schedule: []}]});
            await open({auth, store, ...serverOptions});
            await evaluate(`currentUser = {getIdToken: async () => 'token-ann', delete: async () => { window.accountDeleted = true; }};
                window.confirm = () => true;
                window.blobs = []; URL.createObjectURL = (blob) => { window.blobs.push(blob); return 'blob:test'; };
                HTMLAnchorElement.prototype.click = function () { window.downloaded = this.download; };`);
        };

        it('can download a copy of it', async () => {
            await signedIn();
            await evaluate(`document.querySelector('#export-data-button').click()`);
            await waitUntil(`window.downloaded`, 'the download');

            expect(await evaluate(`window.downloaded`)).toBe('on-duty-data.json');
            const data = JSON.parse(await evaluate(`window.blobs[0].text()`));
            expect(data.uid).toBe('ann');
            expect(data.config.doctors.map(doctor => doctor.id)).toEqual(['zoe', 'zed']);
            expect(data.schedules.map(item => item.id)).toEqual(['s1']);
        }, 120000);

        it('can erase it, and then the account itself', async () => {
            await signedIn();
            await evaluate(`document.querySelector('#delete-account-button').click()`);
            await waitUntil(`window.accountDeleted`, 'the account to be deleted');

            const left = await backend.exportData('ann');
            expect(left).toEqual({config: null, settings: {}, schedules: []});
        }, 120000);

        it('creates API keys for the command line, shows each one once, and revokes them', async () => {
            const apiKeys = createApiKeys({backend: createMemoryApiKeysBackend()});
            await signedIn({apiKeys});
            await evaluate(`document.querySelector('#keys-panel').open = true`);
            await waitUntil(`document.querySelector('#keys-list').textContent === 'No keys yet.'`, 'the empty list');

            await evaluate(`document.querySelector('#keys-name').value = 'my laptop'; document.querySelector('#keys-create').click()`);
            await waitUntil(`/^od_/.test(document.querySelector('#keys-new-value').textContent)`, 'the new key');
            const shown = await evaluate(`document.querySelector('#keys-new-value').textContent`);
            await waitUntil(`document.querySelector('#keys-list').textContent.includes('my laptop')`, 'the key in the list');

            expect(await evaluate(`document.querySelector('#keys-list').textContent`)).not.toContain(shown);
            expect((await apiKeys.authenticate({headers: {authorization: `Bearer ${shown}`}})).uid).toBe('ann');

            await evaluate(`document.querySelector('#keys-list button').click()`);
            await waitUntil(`document.querySelector('#keys-list').textContent === 'No keys yet.'`, 'the key to be revoked');
            await expect(apiKeys.authenticate({headers: {authorization: `Bearer ${shown}`}})).rejects.toThrow(/revoked/);

            // Closing the panel hides the key that was shown
            await evaluate(`document.querySelector('#keys-panel').open = false`);
            await waitUntil(`document.querySelector('#keys-new').classList.contains('hidden')`, 'the key to be hidden');
        }, 120000);

        // The credits: the page shows the balance, asks the server for the maximum, and says what was charged
        describe('with credits', () => {
            const withCredits = async (gift) => {
                const credits = createCredits({backend: createMemoryCreditsBackend(), giftCredits: gift});
                await signedIn({credits});
                await evaluate(`loadConfig().then(() => refreshCredits())`);
                return credits;
            };
            const messageText = () => evaluate(`document.querySelector('#message').textContent`);

            it('shows the balance, the maximum cost and how charging works, with no price in euros', async () => {
                await withCredits(10);
                await waitUntil(`document.querySelector('#credits-balance').textContent === 'Credits: 10'`, 'the balance');
                await waitUntil(`/costs at most 1 credits/.test(document.querySelector('#credits-cost').textContent)`, 'the maximum cost');

                expect(await evaluate(`document.querySelector('#price-estimate').classList.contains('hidden')`)).toBe(true);
                expect(await evaluate(`document.querySelector('#credits-rules').textContent`)).toMatch(/pay for what is calculated.*minimum of 1 credit/);
                expect(await evaluate(`document.querySelector('#credits-howto-list').children.length`)).toBe(5);
                expect(await evaluate(`document.querySelector('#credits-ledger').textContent`)).toMatch(/\+10 credits/);
            }, 120000);

            it('charges, shows the receipt in one line and updates the balance', async () => {
                await withCredits(10);
                await waitUntil(`document.querySelector('#credits-balance').textContent === 'Credits: 10'`, 'the balance');
                await evaluate(`document.querySelector('#generate-button').click()`);
                await waitUntil(`document.querySelector('#message').textContent.length > 0`, 'the result message');

                expect(await messageText()).toMatch(/1 credits charged: \d+ of 2 generations \(.+; minimum 1\)/);
                await waitUntil(`document.querySelector('#credits-balance').textContent === 'Credits: 9'`, 'the new balance');
            }, 120000);

            // PAYMENTS_ENABLED=false: a free service, with no trace of prices, credits or top-ups
            it('shows nothing about credits or prices when payments are turned off', async () => {
                const credits = createCredits({backend: createMemoryCreditsBackend(), giftCredits: 10});
                await signedIn({credits, payments: false});
                await evaluate(`loadConfig().then(() => refreshCredits())`);
                await waitUntil(`configState && configState.payments === false`, 'the configuration');
                await evaluate(`updatePrice()`);

                const hidden = (id) => evaluate(`document.querySelector('${id}').classList.contains('hidden')`);
                expect(await hidden('#credits-balance')).toBe(true);
                expect(await hidden('#credits-box')).toBe(true);
                expect(await hidden('#price-estimate')).toBe(true);
                expect(await hidden('#pricing-tier-badge')).toBe(true);
                expect(await evaluate(`document.querySelector('#version-badge').textContent`)).toBe('free\nbeta');       // a free service says so next to "beta"
                expect(await credits.ledger('ann')).toEqual([]);
            }, 120000);

            it('says so when there are not enough credits', async () => {
                await withCredits(0);
                await evaluate(`document.querySelector('#generate-button').click()`);
                await waitUntil(`/not have enough credits/.test(document.querySelector('#message').textContent)`, 'the message');
                expect(await messageText()).toBe('You do not have enough credits: this calculation needs up to 1 and you have 0.');
            }, 120000);
        });
    });
});
