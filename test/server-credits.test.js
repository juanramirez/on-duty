import {jest} from '@jest/globals';
import {fileURLToPath} from 'node:url';
import {createServer} from '../lib/server.js';
import {createUserConfigStore} from '../lib/user-config-store.js';
import {createMemoryBackend, createMemoryCreditsBackend} from '../lib/stores/memory.js';
import {createCredits} from '../lib/credits.js';
import {LIMITS} from '../lib/limits.js';
import {AuthError} from '../lib/auth.js';
import {smallConfig} from './helpers.js';

// The real worker needs a few seconds, more when the other test files are busy at the same time
jest.setTimeout(30000);

const SLOW_WORKER = fileURLToPath(new URL('./fixtures/slow-worker.js', import.meta.url));
const auth = {
    authenticate: async (req) => {
        const match = String(req.headers.authorization ?? '').match(/^Bearer token-(\w+)$/);
        if (!match) throw new AuthError('Authentication required');
        return {uid: match[1]};
    }
};

let server, base, credits;
const start = async ({gift = 10, ...options} = {}) => {
    credits = createCredits({backend: createMemoryCreditsBackend(), giftCredits: gift});
    server = createServer({
        auth, credits,
        store: createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => smallConfig([['a', 'Ann'], ['b', 'Bob']])}),
        ...options
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
};
afterEach(async () => { if (server) await new Promise(resolve => server.close(resolve)); server = null; });

const call = (user, path, {method = 'GET', body} = {}) => fetch(base + path, {
    method,
    headers: {authorization: `Bearer token-${user}`, ...(body ? {'content-type': 'application/json'} : {})},
    body: body ? JSON.stringify(body) : undefined
});
const json = (response) => response.json();
const begin = (user, month = '2026-12') => call(user, '/api/schedule-jobs', {method: 'POST', body: {month}});
const waitFor = async (user, id, done) => {
    for (let i = 0; i < 300; i++) {
        const job = await json(await call(user, `/api/schedule-jobs/${id}`));
        if (done(job)) return job;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('timed out waiting for the job');
};
const ended = (job) => job.status !== 'running' && job.billing !== null;
const balance = async (user) => (await json(await call(user, '/api/credits'))).balance;

describe('credits over the API', () => {
    beforeEach(() => start());

    it('gives the beta gift on first use and lists the movements', async () => {
        const body = await json(await call('ana', '/api/credits'));
        expect(body).toMatchObject({enabled: true, balance: 10});
        expect(body.ledger).toEqual([expect.objectContaining({type: 'grant', amount: 10})]);
    });

    it('quotes the maximum from the server, with the minimum, whether it can be afforded and the caps', async () => {
        const quote = await json(await call('ana', '/api/quote?month=2026-12'));
        expect(quote).toMatchObject({enabled: true, price: 1, minimum: 1, balance: 10, affordable: true, allowed: true, problems: []});
        expect(typeof quote.beta).toBe('boolean');
        expect((await call('ana', '/api/quote?month=nope')).status).toBe(400);
    });

    it('reserves the price, and when the calculation ends charges what was calculated (minimum 1) and says why', async () => {
        const started = await json(await begin('ana'));
        expect(started.price).toBe(1);
        expect(await balance('ana')).toBe(9);

        const job = await waitFor('ana', started.id, ended);
        expect(job.status).toBe('completed');
        expect(job.billing).toMatchObject({reserved: 1, charged: 1, refunded: 0, generationLimit: 2});
        expect(['generation-limit', 'stagnation', 'stop-score']).toContain(job.billing.reason);
        expect(await balance('ana')).toBe(9);

        const entry = (await json(await call('ana', '/api/credits'))).ledger.find(item => item.id === started.id);
        expect(entry).toMatchObject({type: 'job', status: 'charged', reserved: 1, charged: 1, month: '2026-12'});
    });

    it('also charges the synchronous endpoint (GET /api/schedules)', async () => {
        expect((await call('ana', '/api/schedules?month=2026-12')).status).toBe(200);
        expect(await balance('ana')).toBe(9);
    });

    it('answers 402 with the price and the balance when there are not enough credits, and starts nothing', async () => {
        await server.close();
        await start({gift: 0});
        const response = await begin('ana');
        expect(response.status).toBe(402);
        expect(await json(response)).toMatchObject({code: 'no-credits', price: 1, balance: 0});
        expect((await json(await call('ana', '/api/quote?month=2026-12'))).affordable).toBe(false);
    });

    it('answers 400 when the configuration is above the caps, and takes nothing', async () => {
        await server.close();
        await start({limits: {...LIMITS, populationSize: 5}});
        const response = await begin('ana');
        expect(response.status).toBe(400);
        expect(await json(response)).toMatchObject({code: 'over-limit', details: [expect.stringMatching(/populationSize/)]});
        expect(await balance('ana')).toBe(10);
    });

    it('refuses a second calculation of the same person (409) but not another person\'s', async () => {
        await server.close();
        await start({workerFile: SLOW_WORKER});
        const first = await json(await begin('ana'));

        const second = await begin('ana');
        expect(second.status).toBe(409);
        expect((await json(second)).code).toBe('already-running');
        expect(await balance('ana')).toBe(9);         // the refused one reserved nothing

        expect((await begin('bea')).status).toBe(202);
        await call('ana', `/api/schedule-jobs/${first.id}/cancel`, {method: 'POST'});
    });

    it('answers 429 when the server is full, and when a person has started too many in the hour', async () => {
        await server.close();
        await start({workerFile: SLOW_WORKER, limits: {...LIMITS, jobsInServerAtOnce: 1}});
        await begin('ana');
        const busy = await begin('bea');
        expect(busy.status).toBe(429);
        expect((await json(busy)).code).toBe('busy');
        expect(await balance('bea')).toBe(10);
    });

    it('limits the calculations per person per hour', async () => {
        await server.close();
        await start({limits: {...LIMITS, jobsPerPersonPerHour: 1}});
        const first = await json(await begin('ana'));
        await waitFor('ana', first.id, ended);
        const response = await begin('ana');
        expect(response.status).toBe(429);
        expect((await json(response)).code).toBe('rate-limit');
    });

    it('gives everything back when it is cancelled before any result exists', async () => {
        await server.close();
        await start({workerFile: SLOW_WORKER});
        const started = await json(await begin('ana'));
        expect(await balance('ana')).toBe(9);

        await call('ana', `/api/schedule-jobs/${started.id}/cancel`, {method: 'POST'});
        const job = await waitFor('ana', started.id, ended);
        expect(job.status).toBe('cancelled');
        expect(job.billing).toMatchObject({charged: 0, refunded: 1, reason: 'cancelled-without-result'});
        expect(await balance('ana')).toBe(10);
    });

    it('charges what was calculated (minimum 1) when it is cancelled with a result', async () => {
        await server.close();
        await start({workerFile: SLOW_WORKER});
        const started = await json(await begin('ana'));
        await waitFor('ana', started.id, job => job.latestResult);

        await call('ana', `/api/schedule-jobs/${started.id}/cancel`, {method: 'POST'});
        const job = await waitFor('ana', started.id, ended);
        expect(job.billing).toMatchObject({charged: 1, reason: 'cancelled'});
        expect(await balance('ana')).toBe(9);
    });

    it('stops a calculation at the time limit and settles it like a cancellation', async () => {
        await server.close();
        await start({workerFile: SLOW_WORKER, limits: {...LIMITS, jobMs: 2500}});
        const started = await json(await begin('ana'));
        const job = await waitFor('ana', started.id, ended);
        expect(job.status).toBe('cancelled');
        expect(job.billing).toMatchObject({charged: 1, reason: 'time-limit'});
    });

    it('lets an administrator run several at once, and only an administrator grant credits', async () => {
        await server.close();
        await start({workerFile: SLOW_WORKER, adminUids: ['owner']});
        const first = await json(await begin('owner'));
        expect((await begin('owner')).status).toBe(202);
        await call('owner', `/api/schedule-jobs/${first.id}/cancel`, {method: 'POST'});

        const grant = (user, body) => call(user, '/api/admin/grant', {method: 'POST', body});
        expect((await grant('ana', {uid: 'ana', amount: 5})).status).toBe(403);
        expect((await grant('owner', {uid: 'ana', amount: -1})).status).toBe(400);
        expect((await grant('owner', {uid: 'ana', amount: 5})).status).toBe(200);
        expect(await balance('ana')).toBe(15);
    });

    it('includes the credits in the export of a person\'s data and erases them with the account', async () => {
        await call('ana', '/api/credits');
        expect((await json(await call('ana', '/api/account/export'))).credits).toMatchObject({balance: 10});

        await call('ana', '/api/account', {method: 'DELETE'});
        expect(await credits.exportData('ana')).toEqual({balance: null, ledger: []});
    });

    it('does not charge, or recreate the credits, for a calculation that was running when the account was erased', async () => {
        await server.close();
        await start({workerFile: SLOW_WORKER});
        await begin('ana');
        await call('ana', '/api/account', {method: 'DELETE'});
        await new Promise(resolve => setTimeout(resolve, 400));
        expect(await credits.exportData('ana')).toEqual({balance: null, ledger: []});
    });
});

describe('without credits (local development)', () => {
    beforeEach(() => start({credits: null}));

    it('charges nothing and says the credits are off', async () => {
        expect(await json(await call('ana', '/api/credits'))).toEqual({enabled: false});
        const started = await json(await begin('ana'));
        expect(started.price).toBe(0);
        const job = await waitFor('ana', started.id, job => job.status !== 'running');
        expect(job.billing).toBeNull();
    });
});

// PAYMENTS_ENABLED=false: the service is free, whatever credits are configured
describe('with payments turned off', () => {
    beforeEach(() => start({payments: false, workerFile: SLOW_WORKER}));

    it('says there are no payments: no balance, no price, and /api/config tells the webapp to show nothing', async () => {
        expect(await json(await call('ana', '/api/credits'))).toEqual({enabled: false});
        expect(await json(await call('ana', '/api/quote?month=2026-12'))).toMatchObject({enabled: false, payments: false, price: 0, minimum: 0, balance: null, affordable: true, allowed: true});
        expect((await json(await call('ana', '/api/config'))).payments).toBe(false);
        expect((await json(await call(null, '/api/public-config'))).payments).toBe(false);      // the landing shows "beta · free" before anybody signs in
    });

    it('reserves and charges nothing (the credits it would have are untouched)', async () => {
        const response = await begin('ana');
        const job = await json(response);
        expect(response.status).toBe(202);
        expect(job.price).toBe(0);
        await call('ana', `/api/schedule-jobs/${job.id}/cancel`, {method: 'POST'});

        expect(await credits.balance('ana')).toBe(10);       // only the gift this very call gives: nothing was held
        expect((await credits.ledger('ana')).map(entry => entry.type)).toEqual(['grant']);
        expect((await call('ana', '/api/admin/grant', {method: 'POST', body: {uid: 'ana', amount: 5}})).status).toBe(403);
    });
});

describe('with payments on (the default)', () => {
    beforeEach(() => start());

    it('tells /api/config that there are payments', async () => {
        expect((await json(await call('ana', '/api/config'))).payments).toBe(true);
    });
});
