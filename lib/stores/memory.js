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

        seedFolder: (uid, folder) => { folders.set(uid, structuredClone(folder)); }
    };
};
