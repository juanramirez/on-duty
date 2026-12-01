import {jest} from '@jest/globals';
import {fileURLToPath} from 'node:url';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from '../lib/server.js';
import {createApiKeys} from '../lib/api-keys.js';
import {createCredits} from '../lib/credits.js';
import {createUserConfigStore} from '../lib/user-config-store.js';
import {createMemoryApiKeysBackend, createMemoryBackend, createMemoryCreditsBackend} from '../lib/stores/memory.js';
import {AuthError} from '../lib/auth.js';
import {runCli} from '../lib/cli/commands.js';
import {normalizeUrl} from '../lib/cli/client.js';
import {smallConfig} from './helpers.js';

jest.setTimeout(30000);

const SLOW_WORKER = fileURLToPath(new URL('./fixtures/slow-worker.js', import.meta.url));

describe('the command line', () => {
    let server, base, keys, folder, key;
    const login = {authenticate: async (req) => {
        const match = String(req.headers.authorization ?? '').match(/^Bearer token-(\w+)$/);
        if (!match) throw new AuthError('Authentication required');
        return {uid: match[1]};
    }};

    beforeEach(async () => {
        folder = mkdtempSync(join(tmpdir(), 'on-duty-cli-'));
        keys = createApiKeys({backend: createMemoryApiKeysBackend()});
        server = createServer({
            auth: login, apiKeys: keys,
            credits: createCredits({backend: createMemoryCreditsBackend(), giftCredits: 10}),
            store: createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => smallConfig([['a', 'Ann'], ['b', 'Bob']])})
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${server.address().port}`;
        key = (await keys.create('ann', 'cli')).key;
    });
    afterEach(async () => {
        await new Promise(resolve => server.close(resolve));
        rmSync(folder, {recursive: true, force: true});
    });

    // Runs one command; returns the exit code and what it wrote
    const cli = async (argv, {env = {}, stdin = Readable.from([]), sleep = () => new Promise(resolve => setTimeout(resolve, 20)), signals = new EventEmitter()} = {}) => {
        let out = '', err = '';
        const code = await runCli({
            argv, stdin, sleep, signals,
            env: {ON_DUTY_CONFIG_DIR: folder, ...env},
            stdout: {write: (text) => { out += text; }},
            stderr: {write: (text) => { err += text; }}
        });
        return {code, out, err};
    };
    const signIn = () => cli(['login', '--url', base, '--key', key]);

    it('needs to be signed in', async () => {
        const result = await cli(['credits']);
        expect(result.code).toBe(1);
        expect(result.err).toMatch(/on-duty login/);
    });

    it('signs in with the key, checks it, and keeps it where only its owner can read it', async () => {
        const result = await signIn();
        expect(result).toMatchObject({code: 0, err: expect.stringContaining('balance: 10 credits')});
        expect(statSync(join(folder, 'credentials.json')).mode & 0o777).toBe(0o600);
        expect(JSON.parse(readFileSync(join(folder, 'credentials.json'), 'utf8'))).toEqual({url: base, key});

        expect((await cli(['credits'])).out).toMatch(/Balance: 10 credits/);
    });

    it('asks for the key on its input when it is not given', async () => {
        const result = await cli(['login', '--url', base], {stdin: Readable.from([key + '\n'])});
        expect(result.code).toBe(0);
        expect((await cli(['credits'])).code).toBe(0);
    });

    it('does not save a key the service refuses, nor something that is not a key', async () => {
        const wrong = await cli(['login', '--url', base, '--key', 'od_wrong']);
        expect(wrong.code).toBe(1);
        expect(wrong.err).toMatch(/not valid/);
        expect((await cli(['login', '--url', base, '--key', 'token-ann'])).err).toMatch(/does not look like/);
        expect((await cli(['credits'])).err).toMatch(/Not signed in/);
    });

    it('forgets the key on logout', async () => {
        await signIn();
        expect((await cli(['logout'])).err).toMatch(/deleted/);
        expect((await cli(['credits'])).code).toBe(1);
    });

    it('takes the address and key from the environment, over the saved ones', async () => {
        const result = await cli(['credits'], {env: {ON_DUTY_URL: base, ON_DUTY_API_KEY: key}});
        expect(result.code).toBe(0);
    });

    it('says what happens when the key was revoked', async () => {
        await signIn();
        const [{id}] = await keys.list('ann');
        await keys.revoke('ann', id);
        const result = await cli(['credits']);
        expect(result.code).toBe(1);
        expect(result.err).toMatch(/revoked/);
    });

    it('refuses to send the key without encryption', async () => {
        expect(() => normalizeUrl('http://on-duty.example.org')).toThrow(/unencrypted/);
        expect(normalizeUrl('http://localhost:3000/x')).toBe('http://localhost:3000');
        expect(normalizeUrl('https://on-duty.example.org/')).toBe('https://on-duty.example.org');
        expect((await cli(['login', '--url', 'http://on-duty.example.org', '--key', key])).code).toBe(1);
    });

    it('quotes a month', async () => {
        await signIn();
        const result = await cli(['quote', '--month', '2026-12']);
        expect(result.code).toBe(0);
        expect(result.out).toMatch(/credits/);
        expect((await cli(['quote', '--month', '2026-13'])).err).toMatch(/Usage: --month/);
        expect((await cli(['quote'])).code).toBe(1);
    });

    it('gets and replaces the configuration', async () => {
        await signIn();
        const file = join(folder, 'config.json');
        expect((await cli(['config', 'get', '--out', file])).code).toBe(0);
        const config = JSON.parse(readFileSync(file, 'utf8'));
        expect(config.doctors.map(doctor => doctor.name)).toEqual(['Ann', 'Bob']);

        config.doctors[0].name = 'Anna';
        writeFileSync(file, JSON.stringify(config));
        expect((await cli(['config', 'put', file])).err).toMatch(/saved \(2 doctors\)/);
        expect(JSON.parse((await cli(['config', 'get'])).out).doctors[0].name).toBe('Anna');

        writeFileSync(file, JSON.stringify({...config, doctors: [config.doctors[0]]}));
        const rejected = await cli(['config', 'put', file]);
        expect(rejected.code).toBe(1);
        expect(rejected.err).toMatch(/at least two doctors/);
        expect((await cli(['config', 'put', join(folder, 'nope.json')])).err).toMatch(/Could not read/);
    });

    it('calculates a schedule on the service and says what it cost', async () => {
        await signIn();
        const file = join(folder, 'schedule.txt');
        const result = await cli(['generate', '--month', '2026-12', '--out', file]);
        expect(result.code).toBe(0);
        expect(readFileSync(file, 'utf8')).toMatch(/Ann|Bob/);
        expect(result.err).toMatch(/Charged .* credits/);

        const json = await cli(['generate', '--month', '2026-12', '--json']);
        expect(JSON.parse(json.out)).toMatchObject({month: '2026-12', schedule: expect.any(Array)});
    });

    it('explains a refusal for lack of credits', async () => {
        await signIn();
        const other = (await keys.create('poor', 'cli')).key;
        server.close();
        server = createServer({
            auth: login, apiKeys: keys,
            credits: createCredits({backend: createMemoryCreditsBackend(), giftCredits: 0}),
            store: createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => smallConfig([['a', 'Ann'], ['b', 'Bob']])})
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${server.address().port}`;

        const result = await cli(['generate', '--month', '2026-12'], {env: {ON_DUTY_URL: url, ON_DUTY_API_KEY: other}});
        expect(result.code).toBe(1);
        expect(result.err).toMatch(/Not enough credits/);
    });

    it('stops the calculation on the first Ctrl+C and keeps the best schedule found', async () => {
        server.close();
        server = createServer({
            auth: login, apiKeys: keys, workerFile: SLOW_WORKER,
            credits: createCredits({backend: createMemoryCreditsBackend(), giftCredits: 10}),
            store: createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => smallConfig([['a', 'Ann'], ['b', 'Bob']])})
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${server.address().port}`;

        const signals = new EventEmitter();
        const polls = {count: 0};
        // Ctrl+C once the worker has reported its first schedule
        const sleep = async () => {
            await new Promise(resolve => setTimeout(resolve, 100));
            if (++polls.count === 20) signals.emit('SIGINT');
        };
        const result = await cli(['generate', '--month', '2026-12', '--json'], {env: {ON_DUTY_URL: url, ON_DUTY_API_KEY: key}, signals, sleep});

        expect(result.code).toBe(0);
        expect(result.err).toMatch(/Stopped early/);
        expect(JSON.parse(result.out)).toMatchObject({month: '2026-12', score: 99.0285});
        expect(signals.listenerCount('SIGINT')).toBe(0);
    });

    it('cannot manage keys: that is for the website', async () => {
        const response = await fetch(`${base}/api/keys`, {headers: {authorization: `Bearer ${key}`}});
        expect(response.status).toBe(403);
    });

    it('answers to help and to an unknown command', async () => {
        expect((await cli(['help'])).out).toMatch(/on-duty login/);
        expect((await cli([])).out).toMatch(/Usage:/);
        const unknown = await cli(['frobnicate']);
        expect(unknown.code).toBe(1);
        expect(unknown.err).toMatch(/Unknown command/);
    });
});
