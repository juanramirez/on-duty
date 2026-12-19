import {createServer} from '../lib/server.js';
import {createUserConfigStore} from '../lib/user-config-store.js';
import {createMemoryBackend} from '../lib/stores/memory.js';
import {AuthError} from '../lib/auth.js';
import {serverSettings} from '../lib/settings.js';
import {smallConfig} from './helpers.js';

// tokens are "token-<uid>"; anything else is refused
const auth = {
    authenticate: async (req) => {
        const match = String(req.headers.authorization ?? '').match(/^Bearer token-(\w+)$/);
        if (!match) throw new AuthError('Authentication required');
        return {uid: match[1]};
    }
};

let server, base;
const start = async (options = {}) => {
    server = createServer({
        auth,
        store: createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => smallConfig([['dflt', 'Default Doctor'], ['dflt2', 'Default Two']])}),
        ...options
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
};
afterEach(async () => { if (server) await new Promise(resolve => server.close(resolve)); server = null; });

const call = (user, path, {method = 'GET', body, headers = {}} = {}) =>
    fetch(base + path, {
        method,
        headers: {...(user ? {authorization: `Bearer token-${user}`} : {}), ...(body ? {'content-type': 'application/json'} : {}), ...headers},
        body: body ? JSON.stringify(body) : undefined
    });
const json = async (response) => response.json();

const waitFor = async (user, jobId, done = (job) => job.status !== 'running') => {
    for (let i = 0; i < 300; i++) {
        const job = await json(await call(user, `/api/schedule-jobs/${jobId}`));
        if (done(job)) return job;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('the job did not finish');
};

describe('the API needs a logged-in user', () => {
    beforeEach(() => start());

    it.each([
        ['GET', '/api/account/export'], ['DELETE', '/api/account'], ['GET', '/api/config'], ['PUT', '/api/config'], ['GET', '/api/doctors'], ['GET', '/api/schedules?month=2026-12'],
        ['POST', '/api/schedule-jobs'], ['GET', '/api/schedule-jobs/some-id'], ['POST', '/api/schedule-jobs/some-id/cancel']
    ])('%s %s answers 401 without a token', async (method, path) => {
        const response = await call(null, path, {method, body: method === 'GET' ? undefined : {}});
        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
    });

    it('answers 401 with a token that is not valid', async () => {
        expect((await call(null, '/api/config', {headers: {authorization: 'Bearer forged'}})).status).toBe(401);
    });

    it('keeps the health check and the web page public', async () => {
        expect((await call(null, '/health')).status).toBe(200);
        const page = await call(null, '/');
        expect(page.status).toBe(200);
        expect(page.headers.get('content-type')).toContain('text/html');
    });

    // The author's story is public (it holds nobody's data) and it is where the donation link is
    it("serves the author's page, publicly, with the way to the donation page and to the project", async () => {
        for (const path of ['/story', '/historia']) {
            const response = await call(null, path);
            expect([path, response.status]).toEqual([path, 200]);
            expect(response.headers.get('content-type')).toContain('text/html');
            const html = await response.text();
            expect(html).toContain('https://buymeacoffee.com/juanramirev');
            expect(html).toContain('https://github.com/juanramirez/on-duty');
            expect(html).toContain('/vendor/hospital.jpg');            // the background of the login screen
            expect(html).not.toMatch(/<(script|link)[^>]+(src|href)="https?:/);
        }
    });

    // The page used to load Tailwind, Chart.js and Firebase from third-party CDNs, which told them who was using the service
    it('makes the browser revalidate the libraries (same name, new content) and answers 304 when they did not change', async () => {
        const first = await call(null, '/vendor/tailwind.css');
        const etag = first.headers.get('etag');
        expect(first.headers.get('cache-control')).toBe('no-cache');
        expect(etag).toMatch(/^"[0-9a-f]{20}"$/);
        const again = await call(null, '/vendor/tailwind.css', {headers: {'if-none-match': etag}});
        expect(again.status).toBe(304);
    });

    it('serves the libraries of the page itself, publicly, and nothing else from the disk', async () => {
        const html = await (await call(null, '/')).text();
        expect(html).not.toMatch(/<(script|link)[^>]+(src|href)="https?:/);

        const used = [...html.matchAll(/(?:src|href)="\/vendor\/([\w.-]+)"/g)].map(match => match[1]);
        expect(used.length).toBeGreaterThanOrEqual(5);
        for (const name of used) {
            const response = await call(null, `/vendor/${name}`);
            expect([name, response.status]).toEqual([name, 200]);
            expect((await response.text()).length).toBeGreaterThan(100);      // not an empty file (the logo is a small SVG)
        }
        expect((await call(null, '/vendor/tailwind.css')).headers.get('content-type')).toContain('text/css');
        expect((await call(null, '/vendor/chart.umd.js')).headers.get('content-type')).toContain('javascript');

        for (const path of ['/vendor/server.js', '/vendor/../lib/server.js', '/vendor/..%2Flib%2Fserver.js', '/vendor/%2e%2e/package.json', '/vendor/']) {
            expect([path, (await call(null, path)).status === 200]).toEqual([path, false]);
        }
    });
});

describe("each user's configuration", () => {
    beforeEach(() => start());

    it('starts as the defaults and is private to its owner', async () => {
        expect((await json(await call('ann', '/api/config'))).doctors.map(d => d.id)).toEqual(['dflt', 'dflt2']);

        const saved = await call('ann', '/api/config', {method: 'PUT', body: smallConfig([['zoe', 'Zoe'], ['zed', 'Zed']])});
        expect(saved.status).toBe(200);

        expect((await json(await call('ann', '/api/config'))).doctors.map(d => d.id)).toEqual(['zoe', 'zed']);
        expect((await json(await call('bob', '/api/config'))).doctors.map(d => d.id)).toEqual(['dflt', 'dflt2']);   // bob does not see (or get) ann's
        expect((await json(await call('bob', '/api/doctors'))).doctors.map(d => d.id)).toEqual(['dflt', 'dflt2']);
    });

    it('carries the fields the server decides (pricing tier, version) and does not let the user save them', async () => {
        const config = await json(await call('ann', '/api/config'));
        expect(config).toMatchObject({pricingTier: expect.any(String), beta: expect.any(Boolean), version: expect.any(String)});

        const saved = await json(await call('ann', '/api/config', {method: 'PUT', body: {...smallConfig([['zoe', 'Zoe'], ['zed', 'Zed']]), pricingTier: 'high', beta: false, version: 'hacked'}}));
        expect(saved.pricingTier).toBe(config.pricingTier);
        expect(saved.beta).toBe(config.beta);
        expect(saved.version).toBe(config.version);
    });

    it('saves a configuration with two doctors and the consecutive-days rule on, and warns that it can never be met', async () => {
        const config = smallConfig([['ann', 'Ann'], ['bob', 'Bob']]);
        config.algorithm.hardConstraintKeys = ['commonNotConsecutiveWeekdays'];
        const saved = await json(await call('ann', '/api/config', {method: 'PUT', body: config}));

        expect(saved.warnings).toEqual([{code: 'too-few-doctors-for-consecutive-rule', doctors: 2}]);
        expect((await json(await call('ann', '/api/config'))).doctors).toHaveLength(2);
        expect((await json(await call('ann', '/api/config'))).warnings).toBeUndefined();     // a warning is not part of what is kept
    });

    it('answers 400 with the reasons when the configuration is invalid', async () => {
        const response = await call('ann', '/api/config', {method: 'PUT', body: {...smallConfig([['zoe', 'Zoe'], ['zed', 'Zed']]), offsets: {ghost: 1}}});
        expect(response.status).toBe(400);
        expect((await json(response)).details).toEqual([expect.stringContaining('unknown doctor id "ghost"')]);
    });
});

describe('schedule jobs', () => {
    beforeEach(async () => {
        await start();
        await call('ann', '/api/config', {method: 'PUT', body: smallConfig([['zoe', 'Zoe Zimmer'], ['max', 'Max Mann']])});
        await call('bob', '/api/config', {method: 'PUT', body: smallConfig([['eva', 'Eva Evans'], ['eli', 'Eli Evans']])});
    });

    // Regression: the server used to translate the result with ITS OWN configuration, so a user's calendar came back with other doctors' names
    it("calculates with the requesting user's own doctors, whoever else uses the server", async () => {
        const [a, b] = await Promise.all(['ann', 'bob'].map(async (user) =>
            json(await call(user, '/api/schedule-jobs', {method: 'POST', body: {month: '2026-12'}}))));
        const [ann, bob] = await Promise.all([waitFor('ann', a.id), waitFor('bob', b.id)]);

        expect(ann.status).toBe('completed');
        expect(ann.result.schedule).toHaveLength(31);
        expect([...new Set(ann.result.schedule.map(d => d.doctor.name))].sort()).toEqual(['Max Mann', 'Zoe Zimmer']);
        expect(ann.result.report).toContain('Zoe Zimmer');
        expect(bob.status).toBe('completed');
        expect([...new Set(bob.result.schedule.map(d => d.doctor.name))].sort()).toEqual(['Eli Evans', 'Eva Evans']);
    }, 60000);

    it("does not show, follow or cancel somebody else's job", async () => {
        const job = await json(await call('ann', '/api/schedule-jobs', {method: 'POST', body: {month: '2026-12'}}));

        expect((await call('bob', `/api/schedule-jobs/${job.id}`)).status).toBe(404);
        expect((await call('bob', `/api/schedule-jobs/${job.id}/cancel`, {method: 'POST', body: {}})).status).toBe(404);
        expect((await call('ann', `/api/schedule-jobs/${job.id}`)).status).toBe(200);
        expect((await waitFor('ann', job.id)).status).toBe('completed');      // bob's attempt to cancel changed nothing
    }, 60000);

    it('answers the synchronous /api/schedules with the user\'s own calendar', async () => {
        const response = await call('bob', '/api/schedules?month=2026-12');
        expect(response.status).toBe(200);
        const body = await json(response);
        expect(body).toMatchObject({month: '2026-12', generation: expect.any(Number)});
        expect([...new Set(body.schedule.map(d => d.doctor.name))].sort()).toEqual(['Eli Evans', 'Eva Evans']);
    }, 60000);

    describe('when the hard constraints cannot be met', () => {
        // Nobody can do Wednesdays, whatever the calculation does
        const impossible = () => {
            const config = smallConfig([['zed', 'Zed Zane'], ['yan', 'Yan Young']]);
            config.doctors.forEach(doctor => { doctor.notAvailableWeekdays = ['Wed']; });
            config.algorithm.hardConstraintKeys = ['commonNotConsecutiveWeekdays', 'personalNotAvailableDates', 'personalNotAvailableWeekdays'];
            return config;
        };

        beforeEach(() => call('cy', '/api/config', {method: 'PUT', body: impossible()}));

        it('answers 422 and says where, instead of spending a calculation that cannot succeed', async () => {
            const response = await call('cy', '/api/schedule-jobs', {method: 'POST', body: {month: '2026-12'}});
            const body = await json(response);

            expect(response.status).toBe(422);
            expect(body.code).toBe('infeasible');
            expect(body.feasibility.feasible).toBe(false);
            expect(body.feasibility.firstFailure).toMatchObject({date: '2026-12-02', weekday: 'Wed', kind: 'nobody-available'});
        });

        it('calculates anyway when the person asks for it', async () => {
            const response = await call('cy', '/api/schedule-jobs', {method: 'POST', body: {month: '2026-12', allowInfeasible: true}});

            expect(response.status).toBe(202);
            const job = await waitFor('cy', (await json(response)).id);
            expect(job.status).toBe('completed');
            expect(job.result.hardConstraintsMet).toBe(false);
        }, 60000);

        it('does the same on the synchronous endpoint', async () => {
            const refused = await call('cy', '/api/schedules?month=2026-12');
            expect(refused.status).toBe(422);

            const forced = await call('cy', '/api/schedules', {method: 'POST', body: {month: '2026-12', allowInfeasible: true}});
            expect(forced.status).toBe(200);
        }, 60000);

        it('does not get in the way of a configuration that can be met', async () => {
            const config = smallConfig([['a', 'A'], ['b', 'B'], ['c', 'C']]);
            config.algorithm.hardConstraintKeys = ['commonNotConsecutiveWeekdays', 'personalNotAvailableDates', 'personalNotAvailableWeekdays'];
            await call('dee', '/api/config', {method: 'PUT', body: config});

            const response = await call('dee', '/api/schedule-jobs', {method: 'POST', body: {month: '2026-12'}});
            expect(response.status).toBe(202);
            await waitFor('dee', (await json(response)).id);
        }, 60000);
    });

    it('rejects a month that is not YYYY-MM', async () => {
        expect((await call('ann', '/api/schedule-jobs', {method: 'POST', body: {month: 'soon'}})).status).toBe(400);
    });
});

describe('browser access (CORS)', () => {
    it('answers only the allowed origins when log-in is required', async () => {
        await start({allowedOrigins: ['https://on-duty.example.test']});

        const allowed = await call('ann', '/api/config', {headers: {origin: 'https://on-duty.example.test'}});
        expect(allowed.headers.get('access-control-allow-origin')).toBe('https://on-duty.example.test');
        const other = await call('ann', '/api/config', {headers: {origin: 'https://evil.example.test'}});
        expect(other.headers.get('access-control-allow-origin')).toBeNull();

        const preflight = await call(null, '/api/config', {method: 'OPTIONS', headers: {origin: 'https://on-duty.example.test'}});
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-headers')).toContain('authorization');
    });
});

describe('server settings', () => {
    it('is the open local server by default, and only on this machine', () => {
        expect(serverSettings({})).toEqual({host: '127.0.0.1', port: 3000, projectId: null, allowedOrigins: ['*'], adminUids: [], paymentsEnabled: false, contact: null, captchaSecret: null});
        expect(['true', 'TRUE', '1', 'yes', 'on'].map(value => serverSettings({PAYMENTS_ENABLED: value}).paymentsEnabled)).toEqual([true, true, true, true, true]);
        // The contact form emails through Resend only with its three settings
        expect(serverSettings({RESEND_API_KEY: ' re_k ', CONTACT_FROM: 'On-duty <a@b.c>', CONTACT_TO: 'me@b.c'}).contact).toEqual({apiKey: 're_k', from: 'On-duty <a@b.c>', to: 'me@b.c'});
        expect(serverSettings({RESEND_API_KEY: 're_k', CONTACT_TO: 'me@b.c'}).contact).toBeNull();
        expect(serverSettings({CAPTCHA_SECRET: ' s3cret '}).captchaSecret).toBe('s3cret');
        expect(['false', '0', 'no', 'off', '', 'banana'].map(value => serverSettings({PAYMENTS_ENABLED: value}).paymentsEnabled)).toEqual([false, false, false, false, false, false]);
        expect(() => serverSettings({HOST: '0.0.0.0'})).toThrow(/without log-in/);
    });

    it('requires log-in and explicit origins when it has a Firebase project, and may then listen anywhere', () => {
        expect(serverSettings({FIREBASE_PROJECT_ID: 'p', HOST: '0.0.0.0', PORT: '8080', ALLOWED_ORIGINS: 'https://a.test, https://b.test'}))
            .toEqual({host: '0.0.0.0', port: 8080, projectId: 'p', allowedOrigins: ['https://a.test', 'https://b.test'], adminUids: [], paymentsEnabled: false, contact: null, captchaSecret: null});
        expect(serverSettings({FIREBASE_PROJECT_ID: 'p', ADMIN_UIDS: 'u1, u2'}).adminUids).toEqual(['u1', 'u2']);
        expect(serverSettings({FIREBASE_PROJECT_ID: 'p'}).allowedOrigins).toEqual([]);   // no origin is allowed until configured
    });
});

describe('the data of a person', () => {
    let backend;
    beforeEach(async () => {
        backend = createMemoryBackend();
        await start({store: createUserConfigStore({backend, loadDefaults: async () => smallConfig([['dflt', 'Default Doctor'], ['dflt2', 'Default Two']])})});
        await call('ann', '/api/config', {method: 'PUT', body: smallConfig([['zoe', 'Zoe'], ['zed', 'Zed']])});
        await call('bob', '/api/config', {method: 'PUT', body: smallConfig([['max', 'Max'], ['eva', 'Eva']])});
        backend.seedFolder('ann', {settings: {prefs: {lang: 'es'}}, schedules: [{id: 's1', month: '2026-12', schedule: []}]});
        backend.seedFolder('bob', {settings: {prefs: {lang: 'en'}}, schedules: []});
    });

    it('hands over a copy of everything kept about them, and nothing about anybody else', async () => {
        const response = await call('ann', '/api/account/export');
        expect(response.status).toBe(200);
        expect(response.headers.get('content-disposition')).toContain('attachment');
        const data = await json(response);

        expect(data.uid).toBe('ann');
        expect(data.config.doctors.map(d => d.id)).toEqual(['zoe', 'zed']);
        expect(data.settings).toEqual({prefs: {lang: 'es'}});
        expect(data.schedules.map(item => item.id)).toEqual(['s1']);
        expect(JSON.stringify(data)).not.toMatch(/"(max|eva|bob)"/);
    });

    it('erases everything about them, stops their calculations, and leaves everybody else alone', async () => {
        const job = await json(await call('ann', '/api/schedule-jobs', {method: 'POST', body: {month: '2026-12'}}));
        expect((await call('ann', `/api/schedule-jobs/${job.id}`)).status).toBe(200);

        expect(await json(await call('ann', '/api/account', {method: 'DELETE'}))).toEqual({deleted: true});

        expect((await call('ann', `/api/schedule-jobs/${job.id}`)).status).toBe(404);          // its calculation is gone
        const after = await json(await call('ann', '/api/account/export'));
        expect(after.config).toBeNull();
        expect(after.settings).toEqual({});
        expect(after.schedules).toEqual([]);
        expect((await json(await call('ann', '/api/config'))).doctors.map(d => d.id)).toEqual(['dflt', 'dflt2']);   // back to the defaults

        const bob = await json(await call('bob', '/api/account/export'));
        expect(bob.config.doctors.map(d => d.id)).toEqual(['max', 'eva']);
        expect(bob.settings).toEqual({prefs: {lang: 'en'}});
    });

    it('is not offered where nothing is per person (local mode)', async () => {
        await new Promise(resolve => server.close(resolve));
        await start({auth: {authenticate: async () => ({uid: 'local'})}, store: {get: async () => ({}), save: async (_uid, config) => config}});
        expect((await call('local', '/api/account/export')).status).not.toBe(200);
        expect((await call('local', '/api/account', {method: 'DELETE'})).status).not.toBe(200);
    });
});
