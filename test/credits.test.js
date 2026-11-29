import {createCredits} from '../lib/credits.js';
import {createMemoryCreditsBackend} from '../lib/stores/memory.js';

let clock, credits, backend;
beforeEach(() => {
    clock = new Date('2026-12-01T10:00:00Z');
    backend = createMemoryCreditsBackend();
    credits = createCredits({backend, giftCredits: 10, now: () => new Date(clock)});
});
const hold = (jobId, amount, uid = 'ana') => credits.hold({uid, jobId, amount, month: '2026-12', generationLimit: 500});

describe('the balance', () => {
    it('gives 10 credits of beta gift on first use, once, and notes it in the ledger', async () => {
        expect(await credits.balance('ana')).toBe(10);
        expect(await credits.balance('ana')).toBe(10);
        const ledger = await credits.ledger('ana');
        expect(ledger).toHaveLength(1);
        expect(ledger[0]).toMatchObject({type: 'grant', amount: 10});
    });

    it('keeps each person apart', async () => {
        await hold('j1', 4);
        expect(await credits.balance('bea')).toBe(10);
        expect(await credits.balance('ana')).toBe(6);
    });
});

describe('hold, settle and refund', () => {
    it('takes the price at the start and gives back what was not calculated', async () => {
        expect((await hold('j1', 3.04)).balance).toBe(6.96);
        const settled = await credits.settle({uid: 'ana', jobId: 'j1', charge: 1.52, generations: 250, reason: 'stagnation'});
        expect(settled).toMatchObject({settled: true, balance: 8.48});
        expect(settled.entry).toMatchObject({status: 'charged', reserved: 3.04, charged: 1.52, generations: 250, reason: 'stagnation'});
    });

    it('refuses to start when the balance does not reach, and takes nothing', async () => {
        expect(await hold('j1', 10.01)).toEqual({ok: false, balance: 10});
        expect(await credits.balance('ana')).toBe(10);
        expect((await credits.ledger('ana')).some(entry => entry.type === 'job')).toBe(false);
    });

    it('lets the whole balance be spent, to the cent', async () => {
        expect((await hold('j1', 10)).ok).toBe(true);
        expect(await credits.balance('ana')).toBe(0);
        expect((await hold('j2', 1)).ok).toBe(false);
    });

    it('gives the whole reserve back on a refund', async () => {
        await hold('j1', 3);
        const refunded = await credits.refund({uid: 'ana', jobId: 'j1', reason: 'failed'});
        expect(refunded).toMatchObject({settled: true, balance: 10});
        expect(refunded.entry).toMatchObject({status: 'refunded', charged: 0, reason: 'failed'});
    });

    it('never charges more than was held', async () => {
        await hold('j1', 2);
        expect((await credits.settle({uid: 'ana', jobId: 'j1', charge: 99, generations: 500, reason: 'generation-limit'})).balance).toBe(8);
    });

    // Regression-style: doing it twice must not charge or return twice
    it('is idempotent: holding, settling or refunding the same job twice changes nothing the second time', async () => {
        await hold('j1', 3);
        await hold('j1', 3);
        expect(await credits.balance('ana')).toBe(7);

        await credits.settle({uid: 'ana', jobId: 'j1', charge: 1, generations: 1, reason: 'cancelled'});
        const again = await credits.settle({uid: 'ana', jobId: 'j1', charge: 1, generations: 1, reason: 'cancelled'});
        expect(again.settled).toBe(false);
        expect((await credits.refund({uid: 'ana', jobId: 'j1', reason: 'late'})).settled).toBe(false);
        expect(await credits.balance('ana')).toBe(9);
    });

    it('does not let two requests at once spend the same balance', async () => {
        const results = await Promise.all([hold('j1', 6), hold('j2', 6), hold('j3', 6)]);
        expect(results.filter(result => result.ok)).toHaveLength(1);
        expect(await credits.balance('ana')).toBe(4);
    });

    it('does nothing for a job that was never held', async () => {
        expect((await credits.settle({uid: 'ana', jobId: 'nope', charge: 1, generations: 1, reason: 'x'})).settled).toBe(false);
        expect((await credits.refund({uid: 'ana', jobId: 'nope', reason: 'x'})).settled).toBe(false);
    });
});

describe('grants by hand', () => {
    it('adds to the balance and shows in the ledger', async () => {
        await credits.balance('ana');
        clock = new Date('2026-12-01T10:05:00Z');
        await credits.grant({uid: 'ana', amount: 5});
        expect(await credits.balance('ana')).toBe(15);
        expect((await credits.ledger('ana'))[0]).toMatchObject({type: 'grant', amount: 5});
    });
});

describe('reserves left behind by a restart', () => {
    it('gives back the ones older than the time limit and leaves the recent ones', async () => {
        await hold('old', 3);
        clock = new Date('2026-12-01T11:00:00Z');
        await hold('recent', 2, 'bea');

        expect(await credits.recoverStale({olderThanMs: 30 * 60 * 1000})).toBe(1);
        expect(await credits.balance('ana')).toBe(10);
        expect(await credits.balance('bea')).toBe(8);
        expect((await credits.ledger('ana')).find(entry => entry.id === 'old')).toMatchObject({status: 'refunded', reason: 'server-restart'});
    });
});

describe('a person\'s data', () => {
    it('is exported with the ledger, and erased with the reserves still open', async () => {
        await hold('j1', 3);
        expect(await credits.exportData('ana')).toMatchObject({balance: 7, ledger: expect.any(Array)});

        await credits.deleteData('ana');
        expect(await credits.exportData('ana')).toEqual({balance: null, ledger: []});
        expect(await credits.recoverStale({olderThanMs: -1})).toBe(0);
        expect(await credits.balance('ana')).toBe(10);       // a new account, with its gift
    });
});
