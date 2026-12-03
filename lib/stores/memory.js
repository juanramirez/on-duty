// Volatile backend: tests and throw-away runs.
export const createMemoryBackend = () => {
    const configs = new Map();
    // What the webapp itself keeps in the user's folder (preferences, history of schedules); tests put things in with seedFolder
    const folders = new Map();

    return {
        load: async (uid) => configs.has(uid) ? structuredClone(configs.get(uid)) : null,
        save: async (uid, config) => { configs.set(uid, structuredClone(config)); },

        exportData: async (uid) => ({
            config: configs.has(uid) ? structuredClone(configs.get(uid)) : null,
            ...structuredClone(folders.get(uid) ?? {settings: {}, schedules: []})
        }),
        deleteData: async (uid) => { configs.delete(uid); folders.delete(uid); },
        // Has the person ever used the service? (saved configuration, or something in their folder)
        hasData: async (uid) => configs.has(uid) || folders.has(uid),

        seedFolder: (uid, folder) => { folders.set(uid, structuredClone(folder)); }
    };
};

// Volatile credits backend (tests and throw-away runs). Transactions run one after another, like Firestore's would on one account.
export const createMemoryCreditsBackend = () => {
    const accounts = new Map();      // uid -> {balance, updatedAt}
    const entries = new Map();       // uid -> Map(entryId -> entry)
    const holds = new Map();         // jobId -> {uid, createdAt}
    let queue = Promise.resolve();

    const entriesOf = (uid) => {
        if (!entries.has(uid)) entries.set(uid, new Map());
        return entries.get(uid);
    };

    return {
        transaction: (uid, fn) => {
            const result = queue.then(async () => {
                const writes = [];
                const tx = {
                    account: async () => accounts.has(uid) ? structuredClone(accounts.get(uid)) : null,
                    entry: async (id) => entriesOf(uid).has(id) ? structuredClone(entriesOf(uid).get(id)) : null,
                    setAccount: (account) => writes.push(() => accounts.set(uid, structuredClone(account))),
                    setEntry: (id, entry) => writes.push(() => entriesOf(uid).set(id, structuredClone(entry))),
                    setHold: (jobId, hold) => writes.push(() => holds.set(jobId, structuredClone(hold))),
                    deleteHold: (jobId) => writes.push(() => holds.delete(jobId))
                };
                const value = await fn(tx);
                writes.forEach(write => write());     // nothing is written if fn threw
                return value;
            });
            queue = result.catch(() => {});
            return result;
        },
        listEntries: async (uid, limit) => [...entriesOf(uid).entries()]
            .map(([id, entry]) => ({id, ...structuredClone(entry)}))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .slice(0, limit),
        listHolds: async () => [...holds.entries()].map(([jobId, hold]) => ({jobId, ...hold})),
        exportUser: async (uid) => ({
            balance: accounts.get(uid)?.balance ?? null,
            ledger: [...entriesOf(uid).entries()].map(([id, entry]) => ({id, ...structuredClone(entry)}))
        }),
        deleteUser: async (uid) => {
            accounts.delete(uid);
            entries.delete(uid);
            for (const [jobId, hold] of holds) if (hold.uid === uid) holds.delete(jobId);
        }
    };
};

// Volatile API keys backend (tests and throw-away runs): records by the hash of the key
export const createMemoryApiKeysBackend = () => {
    const records = new Map();      // hash -> {id, uid, label, hint, createdAt}

    const ofUser = (uid) => [...records.entries()].filter(([, record]) => record.uid === uid);

    return {
        put: async (hash, record) => { records.set(hash, structuredClone(record)); },
        get: async (hash) => records.has(hash) ? structuredClone(records.get(hash)) : null,
        list: async (uid) => ofUser(uid).map(([, record]) => structuredClone(record)),
        listWithHashes: async (uid) => ofUser(uid).map(([hash, record]) => ({hash, record: structuredClone(record)})),
        delete: async (hash) => { records.delete(hash); },
        deleteUser: async (uid) => { for (const [hash] of ofUser(uid)) records.delete(hash); }
    };
};

// Volatile members and invitations backend (tests and throw-away runs)
export const createMemoryMembersBackend = () => {
    const members = new Map();          // uid -> member
    const invitations = new Map();      // hash -> invitation

    const withHashes = (createdBy) => [...invitations.entries()]
        .filter(([, record]) => createdBy === null || record.createdBy === createdBy)
        .map(([hash, record]) => ({hash, record: structuredClone(record)}));

    return {
        getMember: async (uid) => members.has(uid) ? structuredClone(members.get(uid)) : null,
        putMember: async (uid, record) => { members.set(uid, structuredClone(record)); },
        listMembers: async () => [...members.values()].map(member => structuredClone(member)),
        deleteMember: async (uid) => { members.delete(uid); },
        clearInviter: async (uid) => { for (const member of members.values()) if (member.invitedBy === uid) member.invitedBy = null; },

        putInvitation: async (hash, record) => { invitations.set(hash, structuredClone(record)); },
        getInvitation: async (hash) => invitations.has(hash) ? structuredClone(invitations.get(hash)) : null,
        listInvitations: async (createdBy) => withHashes(createdBy),
        deleteInvitation: async (hash) => { invitations.delete(hash); },
        deleteInvitationsOf: async (uid) => { for (const [hash, record] of [...invitations]) if (record.createdBy === uid) invitations.delete(hash); },
        claimInvitation: async (hash, {decide, uid, at}) => {
            const record = invitations.get(hash);
            if (!record) return {status: 'missing'};
            const reason = decide(record);
            if (reason) return {status: reason};
            Object.assign(record, {usedBy: uid, usedAt: at});
            return {status: 'ok', record: structuredClone(record)};
        }
    };
};

// Volatile messages of the contact form (tests and throw-away runs)
export const createMemoryContactBackend = () => {
    const messages = new Map();

    return {
        put: async (id, record) => { messages.set(id, structuredClone(record)); },
        update: async (id, fields) => { messages.set(id, {...messages.get(id), ...fields}); },
        list: async () => [...messages.values()].map(message => structuredClone(message))
    };
};
