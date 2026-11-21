// A tiny configuration that calculates in a fraction of a second (tests only)
export const smallConfig = (doctors) => ({
    doctors: doctors.map(([id, name]) => ({id, name, notAvailableWeekdays: []})),
    dates: {notAvailableDates: {}, desiredDutyDates: {}, desiredFreeDates: {}},
    offsets: {},
    algorithm: {
        elitism: 0.1, generationLimit: 2, mutationProbability: 0.5, mutationAggresivity: 0.5, populationSize: 10, stopScore: 100,
        tournamentSelectionRatio: 0.65, islandOptions: {islands: 1, migration: 0.1, epoch: 20}, offsetRatio: 0.75,
        evaluatorWeights: {avoidBackToBack: 1, totalDutyDaysBalance: 1, weekendDaysBalance: 1, personalNotAvailableDates: 10, personalNotAvailableWeekdays: 10},
        hardConstraintKeys: []
    }
});
