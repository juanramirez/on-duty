// What protects the server (docs/fase-2-creditos.es.md, section 5). Values decided on 2026-11-27 for the beta.
import {algorithmWork} from './pricing.js';

export const LIMITS = {
    populationSize: 2000,
    islands: 4,
    generationLimit: 1000,
    totalWork: 1_500_000,                // population × islands × generations: the one that really bounds the cost
    jobMs: 30 * 60 * 1000,               // a calculation is stopped after 30 minutes (and charged for what it did)
    jobsPerPersonAtOnce: 1,              // (an administrator is exempt, for testing)
    jobsInServerAtOnce: 2,
    jobsPerPersonPerHour: 10
};

// Why a configuration cannot be calculated, as readable messages (empty if it can)
export const limitErrors = (config, limits = LIMITS) => {
    const {populationSize, generationLimit, islandOptions} = config.algorithm;
    const islands = islandOptions?.islands || 1;
    const errors = [];

    if (populationSize > limits.populationSize) errors.push(`populationSize: at most ${limits.populationSize} per island`);
    if (islands > limits.islands) errors.push(`islands: at most ${limits.islands}`);
    if (generationLimit > limits.generationLimit) errors.push(`generationLimit: at most ${limits.generationLimit}`);
    if (algorithmWork(config.algorithm) > limits.totalWork) {
        errors.push(`population × islands × generations is ${algorithmWork(config.algorithm)}; the most allowed is ${limits.totalWork}`);
    }

    return errors;
};
