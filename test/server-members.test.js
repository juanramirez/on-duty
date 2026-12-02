import {createServer} from '../lib/server.js';
import {createUserConfigStore} from '../lib/user-config-store.js';
import {createApiKeys} from '../lib/api-keys.js';
import {createMembers} from '../lib/members.js';
import {createMemoryApiKeysBackend, createMemoryBackend, createMemoryMembersBackend} from '../lib/stores/memory.js';
import {AuthError} from '../lib/auth.js';
import {smallConfig} from './helpers.js';

const auth = {
    authenticate: async (req) => {
        const match = String(req.headers.authorization ?? '').match(/^Bearer token-(\w+)$/);
        if (!match) throw new AuthError('Authentication required');
        return {uid: match[1], email: `${match[1]}@example.com`};
    }
};

let server, base, store, apiKeys;
const start = async ({withMembers = true} = {}) => {
    store = createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => smallConfig([['a', 'Ann'], ['b', 'Bob']])});
    apiKeys = createApiKeys({backend: createMemoryApiKeysBackend()});
    const members = createMembers({backend: createMemoryMembersBackend(), adminUids: ['root'], hasLegacyData: (uid) => store.hasData(uid)});
    server = createServer({auth, store, apiKeys, ...(withMembers ? {members} : {}), adminUids: ['root']});
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
};
afterEach(async () => { if (server) await new Promise(resolve => server.close(resolve)); server = null; });

const call = (user, path, {method = 'GET', body, token} = {}) => fetch(base + path, {
    method,
    headers: {...(user ? {authorization: `Bearer ${token ?? `token-${user}`}`} : {}), ...(body ? {'content-type': 'application/json'} : {})},
    body: body ? JSON.stringify(body) : undefined
});
const json = (response) => response.json();
const invite = async (user, body = {label: 'Someone'}) => json(await call(user, '/api/invitations', {method: 'POST', body}));

describe('the service behind registration', () => {
    beforeEach(() => start());

    it('says it needs a login (the webapp then shows the login and registration screen)', async () => {
        expect(await json(await call(null, '/api/public-config'))).toMatchObject({loginRequired: true, version: expect.any(String)});
    });

    // Regression: the app was painted for an instant before the landing replaced it (the page only knew after asking the server)
    it('marks the page as behind registration from the first byte, so the app is not painted before the landing', async () => {
        expect(await (await call(null, '/')).text()).toMatch(/<html lang="en" data-login-required>/);
    });

    it('keeps out whoever has logged in but is not a member, and says why', async () => {
        const response = await call('stranger', '/api/config');

        expect(response.status).toBe(403);
        expect(await json(response)).toMatchObject({code: 'not-registered'});
        expect((await call('stranger', '/api/schedule-jobs', {method: 'POST', body: {month: '2026-12'}})).status).toBe(403);
        expect((await call(null, '/api/config')).status).toBe(401);
        expect(await json(await call('stranger', '/api/me'))).toEqual({registered: false, isAdmin: false});
    });

    it('lets in administrators, and registers with an invitation, once', async () => {
        expect((await call('root', '/api/config')).status).toBe(200);
        const {token, label} = await invite('root', {label: 'Ana'});
        expect(label).toBe('Ana');

        expect(await json(await call(null, '/api/invitations/check', {method: 'POST', body: {token}}))).toMatchObject({valid: true});
        const registered = await call('ana', '/api/register', {method: 'POST', body: {token}});
        expect(registered.status).toBe(201);
        expect(await json(registered)).toMatchObject({registered: true, canInvite: false});
        expect((await call('ana', '/api/config')).status).toBe(200);

        const again = await call('bob', '/api/register', {method: 'POST', body: {token}});
        expect(again.status).toBe(400);
        expect(await json(again)).toMatchObject({code: 'invalid-invitation', error: 'That invitation has already been used'});
        expect((await call('bob', '/api/config')).status).toBe(403);
        expect(await json(await call(null, '/api/invitations/check', {method: 'POST', body: {token}}))).toEqual({valid: false, reason: 'used'});
    });

    it('needs the login to register, and a token that is an invitation', async () => {
        expect((await call(null, '/api/register', {method: 'POST', body: {token: 'inv_x'}})).status).toBe(401);
        const wrong = await call('ana', '/api/register', {method: 'POST', body: {token: 'inv_made-up'}});
        expect(wrong.status).toBe(400);
        expect(await json(wrong)).toMatchObject({code: 'invalid-invitation'});
    });

    it('registers by themselves those who were already using the service', async () => {
        await store.save('veteran', smallConfig([['x', 'Xan'], ['y', 'Yoli']]));

        expect(await json(await call('veteran', '/api/me'))).toMatchObject({registered: true});
        expect((await call('veteran', '/api/config')).status).toBe(200);
    });

    it('lets members with a quota (given by an administrator) invite, and only them', async () => {
        const {token} = await invite('root', {label: 'Ana', grants: 1});
        await call('ana', '/api/register', {method: 'POST', body: {token}});

        expect(await json(await call('ana', '/api/me'))).toMatchObject({canInvite: true, invitations: {quota: 1, used: 0, remaining: 1}});
        const second = await call('ana', '/api/invitations', {method: 'POST', body: {label: 'Bob'}});
        expect(second.status).toBe(201);
        const third = await call('ana', '/api/invitations', {method: 'POST', body: {label: 'Cat'}});
        expect(third.status).toBe(403);
        expect(await json(third)).toMatchObject({code: 'no-invitations'});

        // Only an administrator changes a quota or sees the members
        expect((await call('ana', '/api/admin/members')).status).toBe(403);
        expect((await call('ana', '/api/admin/members/ana', {method: 'PUT', body: {inviteQuota: 50}})).status).toBe(403);
        const set = await call('root', '/api/admin/members/ana', {method: 'PUT', body: {inviteQuota: 3}});
        expect(await json(set)).toMatchObject({uid: 'ana', inviteQuota: 3});
        expect((await call('ana', '/api/invitations', {method: 'POST', body: {label: 'Cat'}})).status).toBe(201);
        expect((await json(await call('root', '/api/admin/members'))).members.map(member => member.uid).sort()).toEqual(['ana', 'root']);
    });

    it('lists and revokes invitations', async () => {
        const {id, token} = await invite('root', {label: 'Ana'});
        expect((await json(await call('root', '/api/invitations'))).invitations).toEqual([expect.objectContaining({id, label: 'Ana', used: false})]);

        expect((await call('root', `/api/invitations/${id}`, {method: 'DELETE'})).status).toBe(200);
        expect((await call('root', `/api/invitations/${id}`, {method: 'DELETE'})).status).toBe(404);
        expect((await call('ana', '/api/register', {method: 'POST', body: {token}})).status).toBe(400);
    });

    it('does not let an API key register people, invite or change quotas (that needs the log-in of the website)', async () => {
        const {key} = await apiKeys.create('root', 'cli');

        const attempts = [
            call('root', '/api/invitations', {method: 'POST', body: {label: 'Ana'}, token: key}),
            call('root', '/api/admin/members/root', {method: 'PUT', body: {inviteQuota: 9}, token: key}),
            call('root', '/api/register', {method: 'POST', body: {token: 'inv_x'}, token: key})
        ];
        for (const response of await Promise.all(attempts)) {
            expect(response.status).toBe(403);
            expect(await json(response)).toMatchObject({code: 'login-required'});
        }
        // ...but it works as its owner for the rest
        expect((await call('root', '/api/config', {token: key})).status).toBe(200);
    });

    it('includes the membership in the export of the data and erases it with the account', async () => {
        const {token} = await invite('root', {label: 'Ana'});
        await call('ana', '/api/register', {method: 'POST', body: {token}});

        const exported = await json(await call('ana', '/api/account/export'));
        expect(exported.membership).toMatchObject({member: {uid: 'ana', via: 'invitation', invitedBy: 'root'}});

        expect((await call('ana', '/api/account', {method: 'DELETE'})).status).toBe(200);
        expect((await call('ana', '/api/config')).status).toBe(403);
    });
});

describe('without registration (local development)', () => {
    beforeEach(() => start({withMembers: false}));

    it('has no login screen and everybody who logs in may use it', async () => {
        expect(await json(await call(null, '/api/public-config'))).toMatchObject({loginRequired: false});
        expect((await call('anyone', '/api/config')).status).toBe(200);
        expect(await (await call(null, '/')).text()).not.toContain('<html lang="en" data-login-required>');
    });
});
