import {generationLimit} from './active-config.js';
import {evaluatorWeights, hardConstraintKeys} from './active-config.js';
import {dutyViolations, hardConstraintsMet} from './evaluators/index.js';
import {generateSchedule, serializeSchedule, totalInitialIndividuals} from './scheduler.js';
import {qualityOf} from './utils/quality.js';
import {scheduleReport} from './utils/schedule.js';

// The worker runs with the requesting user's configuration (see active-config.js), so it is the one that knows the doctors' names
// hardConstraintsMet and quality tell what the score cannot (see utils/quality.js)
const toResponse = ({schedule, score, mean, generation, stopReason}) => {
    const hardMet = hardConstraintsMet({schedule});
    const violations = dutyViolations({schedule});

    return {
        score, mean, generation,
        ...(stopReason ? {stopReason} : {}),
        hardConstraintsMet: hardMet,
        quality: qualityOf({score, hardConstraintsMet: hardMet, weights: evaluatorWeights, hardKeys: hardConstraintKeys ?? []}),
        schedule: serializeSchedule({schedule}).map(duty => ({...duty, violations: violations.get(duty.timestamp) ?? []})),
        report: scheduleReport({schedule})
    };
};

// A worker serves one job: once it has sent the outcome it must leave (the IPC channel would keep it alive for ever)
const finish = (message) => process.send ? process.send(message, () => process.exit(0)) : process.exit(0);

process.on('message', async (message) => {
    if (message?.type !== 'start') return;

    try {
        let evolveProgress = null;

        const result = await generateSchedule({
            monthTimestamp: message.monthTimestamp,
            onInitProgress: ({current}) => {
                process.send?.({
                    type: 'progress',
                    progress: {
                        phase: 'initializing',
                        current,
                        total: totalInitialIndividuals(),
                        percent: Math.round(Math.min(current / totalInitialIndividuals(), 1) * 25)
                    }
                });
            },
            onStats: stats => {
                evolveProgress = {
                    phase: 'evolving',
                    current: stats.generation,
                    total: generationLimit,
                    percent: Math.round(25 + Math.min(stats.generation / generationLimit, 1) * 75),
                    bestScore: stats.bestScore,
                    mean: stats.mean,
                    evalCurrent: null,
                    evalTotal: null
                };
                process.send?.({
                    type: 'progress',
                    progress: evolveProgress,
                    best: toResponse({schedule: stats.bestCandidate.schedule, score: stats.bestScore, mean: stats.mean, generation: stats.generation})
                });
            },
            onEvalProgress: ({current, total}) => {
                // Also reported while the first generation is still being evaluated, so the client can estimate the time left from the start
                process.send?.({
                    type: 'progress',
                    progress: {
                        ...(evolveProgress || {phase: 'evolving', current: 0, total: generationLimit, percent: 25}),
                        evalCurrent: current,
                        evalTotal: total
                    }
                });
            }
        });

        finish({type: 'completed', result: toResponse(result)});
    } catch (err) {
        finish({type: 'failed', error: err.message});
    }
});

