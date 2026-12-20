import {createServer} from '../lib/server.js';
import {createApiKeys, MAX_KEYS_PER_USER} from '../lib/api-keys.js';
import {createUserConfigStore} from '../lib/user-config-store.js';
import {createMemoryApiKeysBackend, createMemoryBackend} from '../lib/stores/memory.js';
import {AuthError} from '../lib/auth.js';
import {smallConfig} from './helpers.js';

const request = (bearer) => ({headers: bearer ? {authorization: `Bearer ${bearer}`} : {}});

describe('API keys', () => {
    let backend, keys;
    beforeEach(() => { backend = createMemoryApiKeysBackend(); keys = createApiKeys({backend}); });

    it('creates a key that identifies its owner, and shows it only once', async () => {
        const created = await keys.create('ann', 'laptop');
        expect(created.key).toMatch(/^od_[\w-]{43}$/);
        expect(created).toMatchObject({label: 'laptop', hint: created.key.slice(-4)});

        await expect(keys.authenticate(request(created.key))).resolves.toMatchObject({uid: 'ann', via: 'key'});
        const [listed] = await keys.list('ann');
        expect(JSON.stringify(listed)).not.toContain(created.key);
        expect(listed).not.toHaveProperty('key');
    });

    it('keeps only a hash of the key', async () => {
        const {key} = await keys.create('ann', 'laptop');
        const stored = JSON.stringify([...(await backend.listWithHashes('ann'))]);
        expect(stored).not.toContain(key);
    });

    it('refuses unknown, revoked, malformed and missing keys', async () => {
        const {key, id} = await keys.create('ann', 'laptop');
        await expect(keys.authenticate(request(key + 'x'))).rejects.toBeInstanceOf(AuthError);
        await expect(keys.authenticate(request('od_nope'))).rejects.toBeInstanceOf(AuthError);
        await expect(keys.authenticate(request(null))).rejects.toBeInstanceOf(AuthError);

        expect(await keys.revoke('ann', id)).toBe(true);
        await expect(keys.authenticate(request(key))).rejects.toBeInstanceOf(AuthError);
    });

    it('does not let somebody revoke another person\'s key', async () => {
        const {key, id} = await keys.create('ann', 'laptop');
        expect(await keys.revoke('bob', id)).toBe(false);
        await expect(keys.authenticate(request(key))).resolves.toMatchObject({uid: 'ann'});
    });

    it('needs a name and caps how many keys a person has', async () => {
        await expect(keys.create('ann', '  ')).rejects.toMatchObject({status: 400});
        for (let i = 0; i < MAX_KEYS_PER_USER; i++) await keys.create('ann', `k${i}`);
        await expect(keys.create('ann', 'one more')).rejects.toMatchObject({status: 400});
        await expect(keys.create('bob', 'mine')).resolves.toHaveProperty('key');
    });

    it('erases everything of a person', async () => {
        const {key} = await keys.create('ann', 'laptop');
        await keys.deleteData('ann');
        await expect(keys.authenticate(request(key))).rejects.toBeInstanceOf(AuthError);
    });
});

describe('API keys through the server', () => {
    let server, base, keys;
    const login = {
        authenticate: async (req) => {
            const match = String(req.headers.authorization ?? '').match(/^Bearer token-(\w+)$/);
            if (!match) throw new AuthError('Authentication required');
            return {uid: match[1]};
        }
    };
    const call = (bearer, path, {method = 'GET', body} = {}) => fetch(base + path, {
        method,
        headers: {...(bearer ? {authorization: `Bearer ${bearer}`} : {}), ...(body ? {'content-type': 'application/json'} : {})},
        body: body ? JSON.stringify(body) : undefined
    });

    beforeEach(async () => {
        keys = createApiKeys({backend: createMemoryApiKeysBackend()});
        server = createServer({
            auth: login, apiKeys: keys,
            store: createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => smallConfig([['a', 'Ann'], ['b', 'Bob']])})
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${server.address().port}`;
    });
    afterEach(async () => { await new Promise(resolve => server.close(resolve)); });

    const makeKey = async (user = 'ann', label = 'cli') => (await call(`token-${user}`, '/api/keys', {method: 'POST', body: {label}})).json();

    it('creates, lists and revokes keys for a logged-in person', async () => {
        const response = await call('token-ann', '/api/keys', {method: 'POST', body: {label: 'cli'}});
        expect(response.status).toBe(201);
        const created = await response.json();

        const listed = await (await call('token-ann', '/api/keys')).json();
        expect(listed.keys).toEqual([expect.objectContaining({id: created.id, label: 'cli'})]);
        expect(JSON.stringify(listed)).not.toContain(created.key);
        expect((await (await call('token-bob', '/api/keys')).json()).keys).toEqual([]);

        expect((await call('token-bob', `/api/keys/${created.id}`, {method: 'DELETE'})).status).toBe(404);
        expect((await call('token-ann', `/api/keys/${created.id}`, {method: 'DELETE'})).status).toBe(200);
        expect((await call(created.key, '/api/config')).status).toBe(401);
    });

    it('answers 400 to a key without a name', async () => {
        expect((await call('token-ann', '/api/keys', {method: 'POST', body: {}})).status).toBe(400);
    });

    it('lets a key use the API as its owner', async () => {
        const {key} = await makeKey('ann');
        const config = await (await call(key, '/api/config')).json();
        expect(config.doctors.map(doctor => doctor.name)).toEqual(['Ann', 'Bob']);

        const saved = await call(key, '/api/config', {method: 'PUT', body: {...config, doctors: config.doctors.map((doctor, index) => index === 0 ? {...doctor, name: 'Anna'} : doctor)}});
        expect(saved.status).toBe(200);
        expect((await (await call('token-ann', '/api/config')).json()).doctors[0].name).toBe('Anna');
    });

    it('refuses a wrong key, and a key is not read as a login token', async () => {
        const response = await call('od_wrong', '/api/config');
        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
    });

    it('does not let a key manage keys, erase the account or grant credits', async () => {
        const {key, id} = await makeKey('ann');
        for (const [method, path] of [['GET', '/api/keys'], ['POST', '/api/keys'], ['DELETE', `/api/keys/${id}`], ['DELETE', '/api/account'], ['POST', '/api/admin/grant']]) {
            const response = await call(key, path, {method, body: method === 'POST' ? {label: 'x'} : undefined});
            expect(response.status).toBe(403);
            expect((await response.json()).code).toBe('login-required');
        }
        expect((await call(key, '/api/config')).status).toBe(200);
    });

    it('erases the keys with the account, and includes them in the export', async () => {
        const {key} = await makeKey('ann', 'laptop');
        const exported = await (await call('token-ann', '/api/account/export')).json();
        expect(exported.apiKeys).toEqual([expect.objectContaining({label: 'laptop'})]);
        expect(JSON.stringify(exported)).not.toContain(key);

        await call('token-ann', '/api/account', {method: 'DELETE'});
        expect((await call(key, '/api/config')).status).toBe(401);
    });
});

describe('without API keys', () => {
    it('has no /api/keys and does not understand od_ tokens', async () => {
        const server = createServer({auth: {authenticate: async () => { throw new AuthError('Authentication required'); }}});
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        expect((await fetch(`${base}/api/keys`, {headers: {authorization: 'Bearer od_x'}})).status).toBe(401);
        await new Promise(resolve => server.close(resolve));
    });
});
