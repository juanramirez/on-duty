// Volatile backend: tests and throw-away runs.
export const createMemoryBackend = () => {
    const configs = new Map();

    return {
        load: async (uid) => configs.has(uid) ? structuredClone(configs.get(uid)) : null,
        save: async (uid, config) => { configs.set(uid, structuredClone(config)); }
    };
};
