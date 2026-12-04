// Firestore backend: one document per user in the "userConfigs" collection, written only by the server (it runs with its own
// service credentials, or those of the Google Cloud machine it runs on). The collection must be closed to browsers in the
// Firestore security rules (see firestore.rules). The browser keeps its own things (preferences, history of schedules) in the folder
// users/{uid}; the server reads and deletes it only to export or erase everything about a person.
export const USER_CONFIGS_COLLECTION = 'userConfigs';
export const USER_FOLDERS_COLLECTION = 'users';
// Credits (closed to browsers too): credits/{uid} {balance}, credits/{uid}/ledger/{entryId}, and creditHolds/{jobId} {uid, createdAt}
// (the list of reserves not yet settled, so the ones left by a restart are found without a collection-group index)
export const CREDITS_COLLECTION = 'credits';
export const CREDIT_HOLDS_COLLECTION = 'creditHolds';
// API keys (closed to browsers too): apiKeys/{sha256 of the key} {id, uid, label, hint, createdAt}. The key itself is never kept.
export const API_KEYS_COLLECTION = 'apiKeys';
// Messages of the contact form (closed to browsers too): contactMessages/{id} {name, email, message, createdAt, emailed}
export const CONTACT_COLLECTION = 'contactMessages';
export const MEMBERS_COLLECTION = 'members';
export const INVITATIONS_COLLECTION = 'invitations';

// Firestore timestamps (anything with toDate) as ISO text, so the data can be written out as JSON
const plain = (data) => Object.fromEntries(Object.entries(data).map(([key, value]) =>
    [key, typeof value?.toDate === 'function' ? value.toDate().toISOString() : value]));

// `client` is a @google-cloud/firestore Firestore (or anything with the same collection().doc() get/set API)
export const createFirestoreBackend = ({client}) => {
    const doc = (uid) => client.collection(USER_CONFIGS_COLLECTION).doc(uid);
    const folder = (uid) => client.collection(USER_FOLDERS_COLLECTION).doc(uid);

    return {
        load: async (uid) => {
            const snapshot = await doc(uid).get();
            return snapshot.exists ? snapshot.data().config : null;
        },
        save: async (uid, config) => {
            await doc(uid).set({config, updatedAt: new Date().toISOString()});
        },

        // Everything kept about a person: their configuration and what the webapp keeps in their folder
        exportData: async (uid) => {
            const snapshot = await doc(uid).get();
            const settings = await folder(uid).collection('settings').get();
            const schedules = await folder(uid).collection('schedules').get();
            return {
                config: snapshot.exists ? snapshot.data().config : null,
                settings: Object.fromEntries(settings.docs.map(item => [item.id, plain(item.data())])),
                schedules: schedules.docs.map(item => ({id: item.id, ...plain(item.data())}))
            };
        },
        // Has the person ever used the service? (saved configuration, or something in their folder)
        hasData: async (uid) => {
            if ((await doc(uid).get()).exists) return true;
            const [settings, schedules] = await Promise.all([folder(uid).collection('settings').limit(1).get(), folder(uid).collection('schedules').limit(1).get()]);
            return !settings.empty || !schedules.empty;
        },
        // ...and its erasure (the folder with everything below it)
        deleteData: async (uid) => {
            await client.recursiveDelete(folder(uid));
            await doc(uid).delete();
        }
    };
};

// Options for the Firestore client. On Google Cloud the credentials come from the machine itself; anywhere else (Fly.io...)
// the JSON of a service account key goes in GOOGLE_CREDENTIALS_JSON (a secret, never a file in the image).
export const firestoreOptions = ({projectId, env = process.env}) => {
    const json = env.GOOGLE_CREDENTIALS_JSON;
    if (!json) return {projectId};
    let credentials;
    try { credentials = JSON.parse(json); } catch { throw new Error('GOOGLE_CREDENTIALS_JSON is not valid JSON'); }
    if (!credentials.client_email || !credentials.private_key) throw new Error('GOOGLE_CREDENTIALS_JSON is not a service account key (client_email and private_key are missing)');
    return {projectId, credentials: {client_email: credentials.client_email, private_key: credentials.private_key}};
};

export const createFirestoreCreditsBackend = ({client}) => {
    const account = (uid) => client.collection(CREDITS_COLLECTION).doc(uid);
    const ledger = (uid) => account(uid).collection('ledger');
    const holds = () => client.collection(CREDIT_HOLDS_COLLECTION);

    return {
        // Real Firestore transaction: reads first (they are awaited by the callback), then the writes, retried if the account changed meanwhile
        transaction: (uid, fn) => client.runTransaction(async transaction => {
            const writes = [];
            const tx = {
                account: async () => { const snap = await transaction.get(account(uid)); return snap.exists ? snap.data() : null; },
                entry: async (id) => { const snap = await transaction.get(ledger(uid).doc(id)); return snap.exists ? snap.data() : null; },
                setAccount: (data) => writes.push(() => transaction.set(account(uid), data)),
                setEntry: (id, entry) => writes.push(() => transaction.set(ledger(uid).doc(id), entry)),
                setHold: (jobId, hold) => writes.push(() => transaction.set(holds().doc(jobId), hold)),
                deleteHold: (jobId) => writes.push(() => transaction.delete(holds().doc(jobId)))
            };
            const value = await fn(tx);
            writes.forEach(write => write());
            return value;
        }),
        listEntries: async (uid, limit) => {
            const snapshot = await ledger(uid).orderBy('createdAt', 'desc').limit(limit).get();
            return snapshot.docs.map(item => ({id: item.id, ...item.data()}));
        },
        listHolds: async () => (await holds().get()).docs.map(item => ({jobId: item.id, ...item.data()})),
        exportUser: async (uid) => {
            const snapshot = await account(uid).get();
            const entries = await ledger(uid).get();
            return {balance: snapshot.exists ? snapshot.data().balance : null, ledger: entries.docs.map(item => ({id: item.id, ...item.data()}))};
        },
        deleteUser: async (uid) => {
            const pending = await holds().where('uid', '==', uid).get();
            await Promise.all(pending.docs.map(item => item.ref.delete()));
            await client.recursiveDelete(account(uid));
        }
    };
};

export const createFirestoreApiKeysBackend = ({client}) => {
    const keys = () => client.collection(API_KEYS_COLLECTION);
    const ofUser = async (uid) => (await keys().where('uid', '==', uid).get()).docs;

    return {
        put: async (hash, record) => { await keys().doc(hash).set(record); },
        get: async (hash) => { const snap = await keys().doc(hash).get(); return snap.exists ? snap.data() : null; },
        list: async (uid) => (await ofUser(uid)).map(item => item.data()),
        listWithHashes: async (uid) => (await ofUser(uid)).map(item => ({hash: item.id, record: item.data()})),
        delete: async (hash) => { await keys().doc(hash).delete(); },
        deleteUser: async (uid) => { await Promise.all((await ofUser(uid)).map(item => item.ref.delete())); }
    };
};

export const createFirestoreMembersBackend = ({client}) => {
    const members = () => client.collection(MEMBERS_COLLECTION);
    const invitations = () => client.collection(INVITATIONS_COLLECTION);
    const hashed = (docs) => docs.map(item => ({hash: item.id, record: item.data()}));

    return {
        getMember: async (uid) => { const snap = await members().doc(uid).get(); return snap.exists ? snap.data() : null; },
        putMember: async (uid, record) => { await members().doc(uid).set(record); },
        listMembers: async () => (await members().get()).docs.map(item => item.data()),
        deleteMember: async (uid) => { await members().doc(uid).delete(); },
        clearInviter: async (uid) => {
            const invited = await members().where('invitedBy', '==', uid).get();
            await Promise.all(invited.docs.map(item => item.ref.update({invitedBy: null})));
        },

        putInvitation: async (hash, record) => { await invitations().doc(hash).set(record); },
        getInvitation: async (hash) => { const snap = await invitations().doc(hash).get(); return snap.exists ? snap.data() : null; },
        listInvitations: async (createdBy) => hashed((await (createdBy === null ? invitations() : invitations().where('createdBy', '==', createdBy)).get()).docs),
        deleteInvitation: async (hash) => { await invitations().doc(hash).delete(); },
        deleteInvitationsOf: async (uid) => {
            const own = await invitations().where('createdBy', '==', uid).get();
            await Promise.all(own.docs.map(item => item.ref.delete()));
        },
        // One person only: the transaction fails and retries if two redeem the same invitation at once
        claimInvitation: async (hash, {decide, uid, at}) => client.runTransaction(async tx => {
            const ref = invitations().doc(hash);
            const snap = await tx.get(ref);
            if (!snap.exists) return {status: 'missing'};
            const reason = decide(snap.data());
            if (reason) return {status: reason};
            const record = {...snap.data(), usedBy: uid, usedAt: at};
            tx.set(ref, record);
            return {status: 'ok', record};
        })
    };
};

export const createFirestoreContactBackend = ({client}) => {
    const messages = () => client.collection(CONTACT_COLLECTION);

    return {
        put: async (id, record) => { await messages().doc(id).set(record); },
        update: async (id, fields) => { await messages().doc(id).update(fields); },
        list: async () => (await messages().orderBy('createdAt', 'desc').get()).docs.map(item => item.data())
    };
};

export const createFirestoreClientFor = async ({projectId}) => {
    const {Firestore} = await import('@google-cloud/firestore');
    return new Firestore(firestoreOptions({projectId}));
};

export const createFirestoreBackendFor = async ({projectId}) =>
    createFirestoreBackend({client: await createFirestoreClientFor({projectId})});
