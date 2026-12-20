import {createMembers, INVITATION_TTL_MS} from '../lib/members.js';
import {createMemoryMembersBackend} from '../lib/stores/memory.js';

const DAY = 24 * 60 * 60 * 1000;

const setup = ({legacy = [], adminUids = ['root']} = {}) => {
    let time = Date.UTC(2026, 11, 1);
    const members = createMembers({
        backend: createMemoryMembersBackend(), adminUids, now: () => new Date(time),
        hasLegacyData: async (uid) => legacy.includes(uid)
    });
    return {members, advance: (ms) => { time += ms; }};
};

describe('members and invitations', () => {
    it('lets administrators and people who already used the service in, and nobody else', async () => {
        const {members} = setup({legacy: ['old']});

        expect(await members.isMember('root')).toBe(true);
        expect(await members.isMember('old')).toBe(true);
        expect(await members.isMember('stranger')).toBe(false);
        expect((await members.listMembers()).map(({uid, via}) => [uid, via]).sort()).toEqual([['old', 'legacy'], ['root', 'admin']]);
    });

    it('registers with an invitation, once: a second person cannot use it', async () => {
        const {members} = setup();
        const {token} = await members.createInvitation('root', {label: 'Ana'});

        expect(token).toMatch(/^inv_/);
        expect(await members.check(token)).toMatchObject({valid: true});
        expect(await members.redeem('ana', token, {email: 'ana@example.com'})).toMatchObject({registered: true, canInvite: false});
        expect(await members.isMember('ana')).toBe(true);

        expect(await members.check(token)).toEqual({valid: false, reason: 'used'});
        await expect(members.redeem('bob', token)).rejects.toMatchObject({status: 400, code: 'invalid-invitation', message: 'That invitation has already been used'});
        expect(await members.isMember('bob')).toBe(false);
    });

    it('using it again when already a member uses nothing up', async () => {
        const {members} = setup();
        const {token} = await members.createInvitation('root', {label: 'Ana'});
        await members.redeem('ana', token);
        const second = await members.createInvitation('root', {label: 'Bob'});

        await members.redeem('ana', second.token);
        expect(await members.check(second.token)).toMatchObject({valid: true});
    });

    it('two people redeeming the same invitation at once: only one gets in', async () => {
        const {members} = setup();
        const {token} = await members.createInvitation('root', {label: 'Ana'});

        const outcomes = await Promise.allSettled([members.redeem('ana', token), members.redeem('bob', token)]);
        expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
    });

    it('expires after 14 days', async () => {
        const {members, advance} = setup();
        const {token, expiresAt} = await members.createInvitation('root', {label: 'Ana'});
        expect(new Date(expiresAt).getTime() - Date.UTC(2026, 11, 1)).toBe(INVITATION_TTL_MS);
        expect(INVITATION_TTL_MS).toBe(14 * DAY);

        advance(14 * DAY - 1000);
        expect(await members.check(token)).toMatchObject({valid: true});
        advance(2000);
        expect(await members.check(token)).toEqual({valid: false, reason: 'expired'});
        await expect(members.redeem('ana', token)).rejects.toMatchObject({message: 'That invitation has expired'});
    });

    it('rejects things that are not invitations, without saying more', async () => {
        const {members} = setup();
        for (const token of [undefined, '', 'od_key', 'inv_nope', 42]) {
            expect((await members.check(token)).valid).toBe(false);
            await expect(members.redeem('ana', token)).rejects.toMatchObject({status: 400, code: 'invalid-invitation'});
        }
    });

    it('lets only people with a quota invite, up to it, and revoking an unused one gives it back', async () => {
        const {members} = setup();
        const {token} = await members.createInvitation('root', {label: 'Ana', grants: 2});
        await members.redeem('ana', token);

        expect(await members.me('ana')).toMatchObject({canInvite: true, invitations: {quota: 2, used: 0, remaining: 2}});
        const first = await members.createInvitation('ana', {label: 'Bob'});
        await members.createInvitation('ana', {label: 'Cat'});
        await expect(members.createInvitation('ana', {label: 'Dan'})).rejects.toMatchObject({status: 403, code: 'no-invitations'});

        expect(await members.revokeInvitation('ana', first.id)).toBe('revoked');
        await expect(members.redeem('bob', first.token)).rejects.toMatchObject({status: 400});
        await members.createInvitation('ana', {label: 'Dan'});
        expect((await members.me('ana')).invitations.remaining).toBe(0);
    });

    it('does not let a member without quota invite, nor give invitations to the invited unless they are an administrator', async () => {
        const {members} = setup({legacy: ['old']});

        await expect(members.createInvitation('old', {label: 'Ana'})).rejects.toMatchObject({status: 403, code: 'no-invitations'});
        await expect(members.createInvitation('stranger', {label: 'Ana'})).rejects.toMatchObject({status: 403});
        await members.setQuota('old', 1);
        await expect(members.createInvitation('old', {label: 'Ana', grants: 1})).rejects.toMatchObject({status: 403, code: 'admins-only'});
        await expect(members.createInvitation('root', {label: 'Ana', grants: -1})).rejects.toMatchObject({status: 400});
        await expect(members.createInvitation('root', {label: '  '})).rejects.toMatchObject({status: 400});
    });

    it('lists own invitations, everyone\'s for an administrator; only unused ones can be revoked, only by their owner or an administrator', async () => {
        const {members} = setup({legacy: ['old']});
        await members.isMember('old');
        await members.setQuota('old', 3);
        const mine = await members.createInvitation('old', {label: 'Mine'});
        const theirs = await members.createInvitation('root', {label: 'Root\'s'});

        expect((await members.listInvitations('old')).map(item => item.label)).toEqual(['Mine']);
        expect((await members.listInvitations('root')).map(item => item.label).sort()).toEqual(['Mine', 'Root\'s']);
        expect(await members.revokeInvitation('old', theirs.id)).toBe('missing');

        await members.redeem('ana', mine.token);
        expect(await members.revokeInvitation('old', mine.id)).toBe('used');
        expect(await members.revokeInvitation('root', theirs.id)).toBe('revoked');
    });

    it('validates the quota an administrator sets, and only for members', async () => {
        const {members} = setup({legacy: ['old']});
        await members.isMember('old');

        await expect(members.setQuota('old', 1.5)).rejects.toMatchObject({status: 400});
        await expect(members.setQuota('old', 5000)).rejects.toMatchObject({status: 400});
        await expect(members.setQuota('nobody', 2)).rejects.toMatchObject({status: 404});
        expect(await members.setQuota('old', 4)).toMatchObject({uid: 'old', inviteQuota: 4});
    });

    it('exports what it keeps about a person and erases it, including who they invited', async () => {
        const {members} = setup();
        const {token} = await members.createInvitation('root', {label: 'Ana', grants: 3});
        await members.redeem('ana', token, {email: 'ana@example.com'});
        const invited = await members.createInvitation('ana', {label: 'Bob'});
        await members.redeem('bob', invited.token);

        expect(await members.exportData('ana')).toMatchObject({member: {uid: 'ana', email: 'ana@example.com', invitedBy: 'root'}, invitations: [expect.objectContaining({label: 'Bob', used: true})]});

        await members.deleteData('ana');
        expect(await members.exportData('ana')).toEqual({member: null, invitations: []});
        expect(await members.isMember('ana')).toBe(false);
        expect((await members.listMembers()).find(member => member.uid === 'bob').invitedBy).toBeNull();
    });
});
