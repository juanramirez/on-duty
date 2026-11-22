// The configuration kept in config/*.js (the CLI's and the local single-user server's source of truth, and the template for new users),
// read as one plain object: {doctors, dates, offsets, algorithm}.
const importFresh = (name) => import(`../config/${name}.js?updated=${Date.now()}-${Math.random()}`);

export const loadFileConfig = async () => {
    const [doctors, dates, offsets, algorithm] = await Promise.all(['doctors', 'dates', 'offsets', 'algorithm'].map(importFresh));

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
