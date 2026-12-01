// Personal API keys, for the command line (and anything else that is not a browser with a Google log-in).
//
// - A key looks like `od_` + 43 random characters. It is shown once, when it is created; only its SHA-256 is kept, so a copy of the
//   database cannot be used to call the API. Being 256 random bits, a plain hash is enough (nothing to brute-force, no salt needed).
// - A key belongs to one person (uid) and acts as them. It cannot manage keys, erase the account or grant credits: those need the
//   log-in of the webapp, so a leaked key can be revoked from there and cannot do lasting harm to the account.
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {AuthError} from './auth.js';

export const KEY_PREFIX = 'od_';
export const MAX_KEYS_PER_USER = 5;
const MAX_LABEL_LENGTH = 60;

const hashOf = (key) => createHash('sha256').update(key).digest('hex');
const invalid = (message) => Object.assign(new Error(message), {status: 400});

export const isApiKey = (token) => typeof token === 'string' && token.startsWith(KEY_PREFIX);

// What is shown about a key (never the key itself, nor its hash)
const publicView = ({id, label, hint, createdAt}) => ({id, label, hint, createdAt});

// `backend` keeps records by hash: put(hash, record), get(hash), list(uid), delete(hash), deleteUser(uid)
export const createApiKeys = ({backend, now = () => new Date()}) => ({
    async create(uid, label) {
        const name = String(label ?? '').trim().slice(0, MAX_LABEL_LENGTH);
        if (!name) throw invalid('A name for the key is needed');
        if ((await backend.list(uid)).length >= MAX_KEYS_PER_USER) throw invalid(`At most ${MAX_KEYS_PER_USER} keys: revoke one first`);

        const key = KEY_PREFIX + randomBytes(32).toString('base64url');
        const record = {id: randomUUID(), uid, label: name, hint: key.slice(-4), createdAt: now().toISOString()};
        await backend.put(hashOf(key), record);

        return {key, ...publicView(record)};
    },

    async list(uid) {
        return (await backend.list(uid)).map(publicView).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    // true if the key existed and was the person's
    async revoke(uid, id) {
        const found = (await backend.listWithHashes(uid)).find(item => item.record.id === id);
        if (!found) return false;
        await backend.delete(found.hash);
        return true;
    },

    // Who is calling, from `Authorization: Bearer od_...`
    async authenticate(req) {
        const match = String(req.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i);
        const record = match && isApiKey(match[1]) ? await backend.get(hashOf(match[1])) : null;
        if (!record) throw new AuthError('Invalid or revoked API key');

        return {uid: record.uid, email: null, emailVerified: false, via: 'key'};
    },

    exportData: async (uid) => (await backend.list(uid)).map(publicView),
    deleteData: (uid) => backend.deleteUser(uid)
});
