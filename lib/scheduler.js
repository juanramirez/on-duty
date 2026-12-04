import Genetical from 'genetical';
import {format, fromUnixTime} from 'date-fns';
import {createSchedule} from './schedule/random-factory.js';
import {cross} from "./operators/crossover.js";
import {fitness, hardConstraintsMet} from "./evaluators/index.js";
import {shouldStopForStagnation} from "./utils/stagnation.js";
import {mutate} from "./operators/mutation.js";
import {
    elitism,
    generationLimit,
    islandOptions,
    mutationAggresivity,
    mutationProbability,
    populationSize,
    stagnationEpsilon,
    stagnationGenerations,
    stopScore,
    tournamentSelectionRatio
} from "./active-config.js";
import {getDoctor} from "./utils/doctors.js";

const buildAlgorithm = ({monthTimestamp, onInitProgress, onStats, onEvalProgress, shouldStop}) => {
    let initCount = 0;
    let evalCount = 0;
    const evalTotal = populationSize * (islandOptions.islands || 1);
    const evalStep = Math.max(1, Math.floor(evalTotal / 10));
    const bestScores = [];
    let stopReason = null;
    // The library's own "best of this generation" can get worse: when the islands exchange individuals (every islandOptions.epoch
    // generations) it scrambles each island's order, so its elite is no longer the best. What matters is the best schedule ever seen.
    let bestEver = null;

    const rememberBest = (stats) => {
        if (!bestEver || stats.bestScore > bestEver.score) bestEver = {score: stats.bestScore, candidate: stats.bestCandidate};
        return bestEver;
    };

    const stopFor = (reason) => {
        stopReason = reason;
        return true;
    };

    const algorithm = new Genetical({
        populationSize,
        populationFactory: (populationLength, populationSize, randomGenerator, callback) => {
            try {
                const result = createSchedule({monthTimestamp, randomGenerator});
                initCount++;
                onInitProgress?.({current: initCount});
                callback(null, {schedule: result});
            } catch (err) {
                callback(err);
            }
        },
        terminationCondition: stats =>
            (shouldStop?.() && stopFor('cancelled'))
            || (stats.generation > generationLimit && stopFor('generation-limit'))
            || (bestEver.score >= stopScore && stopFor('stop-score'))
            || (shouldStopForStagnation({
                history: bestScores,
                generations: stagnationGenerations,
                epsilon: stagnationEpsilon,
                hardConstraintsMet: () => hardConstraintsMet({schedule: bestEver.candidate.schedule})
            }) && stopFor('stagnation')),
        fitnessEvaluator: (candidate, callback) => {
            try {
                const score = fitness({schedule: candidate.schedule});
                evalCount++;
                if (evalCount % evalStep === 0 || evalCount >= evalTotal) {
                    onEvalProgress?.({current: Math.min(evalCount, evalTotal), total: evalTotal});
                }
                callback(null, score);
            } catch (err) {
                callback(err);
            }
        },
        evolutionOptions: {
            crossover: (parent1, parent2, points, randomGenerator, callback) => {
                try {
                    callback([
                        {schedule: cross({a: parent1.schedule, b: parent2.schedule, randomGenerator})},
                        {schedule: cross({a: parent2.schedule, b: parent1.schedule, randomGenerator})}
                    ]);
                } catch (err) {
                    console.error('Crossover error:', err.message);
                    callback([parent1, parent2]);
                }
            },
            mutate: (candidate, mutationProbability, randomGenerator, callback) => {
                try {
                    callback(
                        {schedule: mutate({schedule: candidate.schedule, mutationProbability, randomGenerator, mutationAggresivity})}
                    );
                } catch (err) {
                    console.error('Mutation error:', err.message);
                    callback(candidate);
                }
            },
            mutationProbability
        },
        selectionStrategy: Genetical.TOURNAMENT,
        selectionStrategyOptions: {
            tournamentSelection: tournamentSelectionRatio
        },
        elitism,
        islandOptions
    });

    algorithm.on('stats updated', stats => {
        evalCount = 0;
        const best = rememberBest(stats);
        bestScores.push(best.score);
        onStats?.({...stats, bestScore: best.score, bestCandidate: best.candidate});
    });

    return {algorithm, stopReason: () => stopReason, best: () => bestEver};
};

export const totalInitialIndividuals = () =>
    populationSize * (islandOptions.islands || 1);

export const serializeSchedule = ({schedule}) =>
    schedule.map(({timestamp, doctorId}) => {
        const doctor = getDoctor({doctorId});

        return {
            timestamp,
            date: format(fromUnixTime(timestamp), 'yyyy-MM-dd'),
            weekday: format(fromUnixTime(timestamp), 'EEE'),
            doctor: {
                id: doctorId,
                name: doctor?.name || doctorId
            }
        };
    });

export const generateSchedule = ({monthTimestamp, onInitProgress, onStats, onEvalProgress, shouldStop}) =>
    new Promise((resolve, reject) => {
        const {algorithm, stopReason, best} = buildAlgorithm({monthTimestamp, onInitProgress, onStats, onEvalProgress, shouldStop});
        let lastStats = null;

        algorithm.on('stats updated', stats => {
            lastStats = stats;
        });

        algorithm.on('error', reject);

        try {
            algorithm.solve(null, (_lastBest, generation) => {
                const bestEver = best();

                resolve({
                    schedule: bestEver.candidate.schedule,
                    score: bestEver.score,
                    mean: lastStats?.mean ?? null,
                    generation,
                    stopReason: stopReason()
                });
            });
        } catch (err) {
            reject(err);
        }
    });
