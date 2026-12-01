// The configuration kept in config/*.js (the CLI's and the local single-user server's source of truth, and the template for new users),
// read as one plain object: {doctors, dates, offsets, algorithm}.
// `dir` (a file: URL ending in "/") is where the files are; tests point it at a copy so they never rewrite the real ones
export const CONFIG_DIR = new URL('../config/', import.meta.url);

const importFresh = (dir, name) => import(new URL(`${name}.js?updated=${Date.now()}-${Math.random()}`, dir).href);

export const loadFileConfig = async ({dir = CONFIG_DIR} = {}) => {
    const [doctors, dates, offsets, algorithm] = await Promise.all(['doctors', 'dates', 'offsets', 'algorithm'].map(name => importFresh(dir, name)));

    return {
        doctors: doctors.doctors,
        dates: {
            notAvailableDates: dates.notAvailableDates,
            desiredDutyDates: dates.desiredDutyDates,
            desiredFreeDates: dates.desiredFreeDates
        },
        offsets: offsets.dutyDaysOffset,
        algorithm: {
            elitism: algorithm.elitism,
            generationLimit: algorithm.generationLimit,
            mutationProbability: algorithm.mutationProbability,
            mutationAggresivity: algorithm.mutationAggresivity,
            populationSize: algorithm.populationSize,
            stopScore: algorithm.stopScore,
            stagnationGenerations: algorithm.stagnationGenerations,
            stagnationEpsilon: algorithm.stagnationEpsilon,
            tournamentSelectionRatio: algorithm.tournamentSelectionRatio,
            islandOptions: algorithm.islandOptions,
            offsetRatio: algorithm.offsetRatio,
            evaluatorWeights: algorithm.evaluatorWeights,
            hardConstraintKeys: algorithm.hardConstraintKeys
        }
    };
};
