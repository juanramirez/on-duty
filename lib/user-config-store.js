// Each user's configuration (doctors, dates, offsets, algorithm), kept apart from every other user's.
//
// - A user who has never saved anything gets the defaults (the example data in config/*.js).
// - What is saved is normalized and validated first, and its size is capped.
// - The place where it is kept is a backend: memory (tests), Firestore (production) or, for local single-user development,
//   the config/*.js files themselves (createLocalStore).
import {getConfig, getConfigErrorsFor, normalizeConfig, saveConfig} from './config-store.js';
import {CONFIG_DIR, loadFileConfig} from './file-config.js';

export const MAX_CONFIG_BYTES = 64 * 1024;   // also keeps ONDUTY_CONFIG_JSON well below the operating system's limit for an environment variable
export const MAX_DOCTORS = 100;

const invalid = (message, details) => Object.assign(new Error(message), {details});

export const createUserConfigStore = ({backend, loadDefaults = loadFileConfig}) => ({
    async get(uid) {
        return (await backend.load(uid)) ?? normalizeConfig(await loadDefaults());
    },

    async save(uid, config) {
        const normalized = normalizeConfig(config);
        const errors = getConfigErrorsFor(normalized);
        if (normalized.doctors.length > MAX_DOCTORS) errors.push(`doctors: at most ${MAX_DOCTORS} doctors`);
        if (errors.length > 0) throw invalid('Invalid configuration', errors);
        if (JSON.stringify(normalized).length > MAX_CONFIG_BYTES) throw invalid('Invalid configuration', ['configuration is too large']);

        await backend.save(uid, normalized);
        return normalized;
    },

    // Everything kept about a person, to hand it over (GET /api/account/export), and to erase it (DELETE /api/account)
    hasData: async (uid) => (await backend.hasData?.(uid)) ?? false,
    exportData: (uid) => backend.exportData(uid),
    deleteData: (uid) => backend.deleteData(uid)
});

// Local single-user development: the configuration is the config/*.js files, as it always was (nothing is per user).
// `dir` is where those files are (tests use a copy, so saving never rewrites the real ones)
export const createLocalStore = ({dir = CONFIG_DIR} = {}) => ({
    get: async () => {
        const {pricingTier, beta, version, ...config} = await getConfig({dir});
        return config;
    },
    save: async (_uid, config) => {
        const {pricingTier, beta, version, ...saved} = await saveConfig(config, {dir});
        return saved;
    }
});
