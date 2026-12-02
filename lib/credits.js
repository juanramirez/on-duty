// Each person's credits: a balance and a ledger of movements (docs/fase-2-creditos.es.md, section 3).
//
// A calculation moves the balance in two steps, always inside one transaction of the backend:
//   hold    when it starts: the price is taken from the balance and noted in the ledger as 'held' (the ledger entry id is the jobId);
//   settle  when it ends: only what was calculated is charged and the rest of the reserve goes back; or refund, all of it goes back.
// Both are idempotent per jobId: doing them twice never charges or returns twice.
//
// Backend (lib/stores/*.js): transaction(uid, fn) gives fn a `tx` with account(), setAccount(), entry(id), setEntry(id, entry),
// setHold(jobId, hold), deleteHold(jobId) (reads first, then writes); plus listEntries(uid, limit), listHolds(), exportUser(uid), deleteUser(uid).
import {round2} from './pricing.js';

export const GIFT_CREDITS = 10;
const INITIAL_GRANT = 'grant-initial';
const LEDGER_PAGE = 50;

export const createCredits = ({backend, giftCredits = GIFT_CREDITS, now = () => new Date()}) => {
    const stamp = () => now().toISOString();

    // The account as stored, or the one it will be on first use: with the gift (written by `save` together with the first movement)
    const load = async (tx) => {
        const stored = await tx.account();
        return stored ? {account: stored, fresh: false} : {account: {balance: giftCredits}, fresh: true};
    };

    const save = (tx, {fresh}, balance) => {
        tx.setAccount({balance: round2(balance), updatedAt: stamp()});
        if (fresh && giftCredits > 0) tx.setEntry(INITIAL_GRANT, {type: 'grant', amount: giftCredits, note: 'Beta gift', createdAt: stamp()});
    };

    const run = (uid, fn) => backend.transaction(uid, fn);

    const api = {
        // Has the person an account? (does not create one)
        hasAccount: (uid) => run(uid, async tx => (await tx.account()) !== null),

        // Creates the account (with the gift) if the person had none
        balance: (uid) => run(uid, async tx => {
            const loaded = await load(tx);
            if (loaded.fresh) save(tx, loaded, loaded.account.balance);
            return round2(loaded.account.balance);
        }),

        // Takes `amount` from the balance for the job. {ok: false, balance} if it does not reach.
        hold: ({uid, jobId, amount, month, generationLimit}) => run(uid, async tx => {
            const existing = await tx.entry(jobId);
            const loaded = await load(tx);
            if (existing) return {ok: true, balance: round2(loaded.account.balance), repeated: true};
            if (loaded.account.balance < amount) {
                if (loaded.fresh) save(tx, loaded, loaded.account.balance);
                return {ok: false, balance: round2(loaded.account.balance)};
            }

            const balance = loaded.account.balance - amount;
            save(tx, loaded, balance);
            tx.setEntry(jobId, {type: 'job', status: 'held', reserved: amount, charged: null, month, generations: null, generationLimit, reason: null, createdAt: stamp()});
            tx.setHold(jobId, {uid, createdAt: stamp()});
            return {ok: true, balance: round2(balance)};
        }),

        // Charges `charge` (at most what was held) and returns the rest. Does nothing if the job is not held any more.
        settle: ({uid, jobId, charge, generations, reason}) => run(uid, async tx => {
            const entry = await tx.entry(jobId);
            const loaded = await load(tx);
            if (!entry || entry.status !== 'held') return {settled: false, entry: entry ?? null};

            const charged = round2(Math.min(entry.reserved, Math.max(0, charge)));
            const balance = loaded.account.balance + (entry.reserved - charged);
            save(tx, loaded, balance);
            const settled = {...entry, status: 'charged', charged, generations, reason, settledAt: stamp()};
            tx.setEntry(jobId, settled);
            tx.deleteHold(jobId);
            return {settled: true, entry: settled, balance: round2(balance)};
        }),

        // Gives the whole reserve back (failed with no result, cancelled before any result, or the server fell over)
        refund: ({uid, jobId, reason}) => run(uid, async tx => {
            const entry = await tx.entry(jobId);
            const loaded = await load(tx);
            if (!entry || entry.status !== 'held') return {settled: false, entry: entry ?? null};

            const balance = loaded.account.balance + entry.reserved;
            save(tx, loaded, balance);
            const settled = {...entry, status: 'refunded', charged: 0, reason, settledAt: stamp()};
            tx.setEntry(jobId, settled);
            tx.deleteHold(jobId);
            return {settled: true, entry: settled, balance: round2(balance)};
        }),

        // Credits given by hand (only the owner of the service, through the administrator endpoint or the script)
        grant: ({uid, amount, note = 'Granted by hand', id}) => run(uid, async tx => {
            const loaded = await load(tx);
            const balance = loaded.account.balance + amount;
            save(tx, loaded, balance);
            tx.setEntry(id ?? `grant-${now().getTime()}`, {type: 'grant', amount, note, createdAt: stamp()});
            return {balance: round2(balance)};
        }),

        // Latest movements first
        ledger: (uid, limit = LEDGER_PAGE) => backend.listEntries(uid, limit),

        // The jobs that were held for longer than the time limit are dead (jobs live in memory, so a restart loses them): give back
        recoverStale: async ({olderThanMs}) => {
            const cutoff = now().getTime() - olderThanMs;
            const stale = (await backend.listHolds()).filter(hold => new Date(hold.createdAt).getTime() < cutoff);
            for (const {uid, jobId} of stale) await api.refund({uid, jobId, reason: 'server-restart'});
            return stale.length;
        },

        exportData: (uid) => backend.exportUser(uid),
        deleteData: (uid) => backend.deleteUser(uid)
    };

    return api;
};
