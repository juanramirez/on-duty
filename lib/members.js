// Who may use the service: registered members. Nobody registers by themselves: an invitation is needed.
//
// - An invitation is a token like `inv_` + 32 random bytes (base64url), shown once when it is created; only its SHA-256 is kept.
//   It is for one person, once (a second use fails) and it expires (14 days by default). It can be revoked until it is used.
// - Who creates invitations: the administrators (ADMIN_UIDS) without limit, and the members an administrator gave a quota to
//   (`inviteQuota`: how many invitations they may create in all; revoking an unused one gives it back). An administrator may also
//   make an invitation carry a quota for the person who redeems it (`grants`).
// - Administrators are members always. People who were using the service before the invitations existed (they have saved data) become
//   members on their first visit, so nobody is locked out by the change (`hasLegacyData`).
// - Registering is recorded in `members`; the browser's own Firestore folder is closed to non-members by firestore.rules.
import {createHash, randomBytes, randomUUID} from 'node:crypto';

export const INVITATION_PREFIX = 'inv_';
export const INVITATION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_QUOTA = 1000;
const MAX_LABEL_LENGTH = 60;

const hashOf = (token) => createHash('sha256').update(token).digest('hex');
const refused = (message, status, code) => Object.assign(new Error(message), {status, ...(code ? {code} : {})});

const invitationView = ({id, createdBy, label, grants, createdAt, expiresAt, usedBy, usedAt}) =>
    ({id, createdBy, label, grants, createdAt, expiresAt, used: Boolean(usedBy), usedAt: usedAt ?? null});

const memberView = ({uid, email, via, invitedBy, joinedAt, inviteQuota}) => ({uid, email: email ?? null, via, invitedBy: invitedBy ?? null, joinedAt, inviteQuota});

// `backend`: getMember(uid), putMember(uid, record), listMembers(), deleteMember(uid), clearInviter(uid),
//   putInvitation(hash, record), getInvitation(hash), listInvitations(createdBy | null for all) -> [{hash, record}],
//   deleteInvitation(hash), deleteInvitationsOf(uid),
//   claimInvitation(hash, {decide, uid, at}) -> {status: 'missing'} | {status: <reason from decide>} | {status: 'ok', record}
//   (atomic: of two people redeeming the same token at once, only one gets 'ok')
export const createMembers = ({backend, adminUids = [], hasLegacyData = async () => false, now = () => new Date(), ttlMs = INVITATION_TTL_MS}) => {
    const isAdmin = (uid) => adminUids.includes(uid);
    const known = new Set();        // uids already seen as members: one read of the database per person, not per request

    const stamp = () => now().toISOString();
    const reasonToRefuse = (record) => record.usedBy ? 'used' : (record.expiresAt <= stamp() ? 'expired' : null);

    const register = async (uid, fields) => {
        const record = {uid, joinedAt: stamp(), inviteQuota: 0, invitedBy: null, ...fields};
        await backend.putMember(uid, record);
        known.add(uid);
        return record;
    };

    const created = async (uid) => (await backend.listInvitations(uid)).length;

    const api = {
        isAdmin,

        // Is the person a member? Administrators and people who were already using the service become members here.
        async isMember(uid, {email = null} = {}) {
            if (known.has(uid)) return true;
            let member = await backend.getMember(uid);
            if (!member && isAdmin(uid)) member = await register(uid, {via: 'admin', email});
            else if (!member && await hasLegacyData(uid)) member = await register(uid, {via: 'legacy', email});
            if (!member) return false;
            if (!member.email && email) await backend.putMember(uid, {...member, email});
            known.add(uid);
            return true;
        },

        // What the person can do with invitations
        async me(uid, caller = {}) {
            if (!await api.isMember(uid, caller)) return {registered: false, isAdmin: false};
            const stored = await backend.getMember(uid);
            const admin = isAdmin(uid);
            const used = await created(uid);
            return {
                registered: true, isAdmin: admin,
                invitations: {quota: admin ? null : stored.inviteQuota, used, remaining: admin ? null : Math.max(0, stored.inviteQuota - used)},
                canInvite: admin || stored.inviteQuota - used > 0
            };
        },

        // Is this token good to register with? (it says no more than that)
        async check(token) {
            const record = isInvitationToken(token) ? await backend.getInvitation(hashOf(token)) : null;
            const reason = record ? reasonToRefuse(record) : 'missing';
            return reason ? {valid: false, reason} : {valid: true, expiresAt: record.expiresAt};
        },

        // Registers the person with the invitation. Already a member: nothing is used up.
        async redeem(uid, token, {email = null} = {}) {
            if (await api.isMember(uid, {email})) return api.me(uid, {email});
            if (!isInvitationToken(token)) throw refused('That invitation is not valid', 400, 'invalid-invitation');

            const claim = await backend.claimInvitation(hashOf(token), {decide: reasonToRefuse, uid, at: stamp()});
            if (claim.status !== 'ok') {
                throw refused(claim.status === 'expired' ? 'That invitation has expired' : claim.status === 'used' ? 'That invitation has already been used' : 'That invitation is not valid', 400, 'invalid-invitation');
            }
            await register(uid, {via: 'invitation', invitedBy: claim.record.createdBy, invitationId: claim.record.id, inviteQuota: claim.record.grants ?? 0, email});
            return api.me(uid, {email});
        },

        async createInvitation(uid, {label, grants = 0} = {}) {
            const me = await api.me(uid);
            if (!me.registered || !me.canInvite) throw refused('You have no invitations left', 403, 'no-invitations');
            const name = String(label ?? '').trim().slice(0, MAX_LABEL_LENGTH);
            if (!name) throw refused('A note saying who the invitation is for is needed', 400);
            const quota = Number(grants) || 0;
            if (quota !== 0 && !isAdmin(uid)) throw refused('Only an administrator can give invitations to the invited person', 403, 'admins-only');
            if (!Number.isInteger(quota) || quota < 0 || quota > MAX_QUOTA) throw refused(`The invitations given must be a whole number from 0 to ${MAX_QUOTA}`, 400);

            const token = INVITATION_PREFIX + randomBytes(32).toString('base64url');
            const record = {id: randomUUID(), createdBy: uid, label: name, grants: quota, createdAt: stamp(), expiresAt: new Date(now().getTime() + ttlMs).toISOString(), usedBy: null, usedAt: null};
            await backend.putInvitation(hashOf(token), record);
            return {token, ...invitationView(record)};
        },

        // Own invitations; an administrator sees everyone's
        async listInvitations(uid) {
            const items = await backend.listInvitations(isAdmin(uid) ? null : uid);
            return items.map(({record}) => invitationView(record)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        },

        // 'revoked' | 'used' | 'missing'
        async revokeInvitation(uid, id) {
            const found = (await backend.listInvitations(isAdmin(uid) ? null : uid)).find(({record}) => record.id === id);
            if (!found) return 'missing';
            if (found.record.usedBy) return 'used';
            await backend.deleteInvitation(found.hash);
            return 'revoked';
        },

        // Administrators: who is in and how many invitations each may create
        async listMembers() {
            const members = await backend.listMembers();
            return Promise.all(members.map(async member => ({...memberView(member), invitesCreated: await created(member.uid)})));
        },

        async setQuota(uid, quota) {
            const value = Number(quota);
            if (!Number.isInteger(value) || value < 0 || value > MAX_QUOTA) throw refused(`The quota must be a whole number from 0 to ${MAX_QUOTA}`, 400);
            const member = await backend.getMember(uid);
            if (!member) throw refused('That person is not a member', 404);
            await backend.putMember(uid, {...member, inviteQuota: value});
            return memberView({...member, inviteQuota: value});
        },

        async exportData(uid) {
            const member = await backend.getMember(uid);
            const invitations = (await backend.listInvitations(uid)).map(({record}) => invitationView(record));
            return {member: member ? memberView(member) : null, invitations};
        },

        // Erasing the person: their membership and invitations, and the mention of them as who invited others
        async deleteData(uid) {
            known.delete(uid);
            await backend.deleteInvitationsOf(uid);
            await backend.clearInviter(uid);
            await backend.deleteMember(uid);
        }
    };

    return api;
};

export const isInvitationToken = (token) => typeof token === 'string' && token.startsWith(INVITATION_PREFIX) && token.length < 200;
