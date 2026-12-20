import {map, sum} from 'lodash-es';
import {evaluatorWeights, hardConstraintKeys} from '../active-config.js';
import * as commonNotConsecutiveWeekdays from './common-not-consecutive-weekdays.js';
import * as personalNotAvailableWeekdays from './personal-not-available-weekdays.js';
import * as personalNotAvailableDates from './personal-not-available-dates.js';
import * as avoidBackToBack from './avoid-back-to-back.js';
import * as personalDesiredDutyDates from './personal-desired-duty-dates.js';
import * as personalDutiesDistribution from './personal-duties-distribution.js';
import * as totalDutyDaysBalance from './total-duty-days-balance.js';
import * as personalDesiredFreeDates from './personal-desired-free-dates.js';
import * as weekendDaysBalance from './weekend-days-balance.js';
import * as isolatedWeekendDaysBalance from './isolated-weekend-days-balance.js';
import * as maxPossibleFreeWeekends from './max-possible-free-weekends.js';
import * as freeWeekendsBalance from './free-weekends-balance.js';

const evaluators = {
    commonNotConsecutiveWeekdays,
    personalNotAvailableWeekdays,
    personalNotAvailableDates,
    avoidBackToBack,
    personalDesiredDutyDates,
    personalDutiesDistribution,
    totalDutyDaysBalance,
    personalDesiredFreeDates,
    weekendDaysBalance,
    isolatedWeekendDaysBalance,
    maxPossibleFreeWeekends,
    freeWeekendsBalance
};

export const evaluatorNames = new Set(Object.keys(evaluators));

export const fitness = ({schedule}) =>
    sum(
        map(evaluators, (evaluator, evaluatorName) => {
            const evaluatorFitness = evaluator.fitness({schedule});
            if (evaluatorFitness < 0 || evaluatorFitness > 1) {
                throw "Fitness should be between 0 and 1. " + evaluatorName + " gave " + evaluatorFitness;
            }
            return (evaluatorWeights[evaluatorName] ?? 0) * evaluatorFitness
        })
    );

// True when every hard constraint is fully satisfied (each criterion gives 1); with no hard constraints it is trivially true
export const hardConstraintsMet = ({schedule}) =>
    (hardConstraintKeys ?? []).every(key => evaluators[key]?.fitness({schedule}) === 1);

// Which criteria each duty breaks, by timestamp: [{key, hard}]. Only criteria that can be pointed at a duty take part (the balance ones
// are about the schedule as a whole), and a criterion without weight does not count.
export const dutyViolations = ({schedule}) => {
    const result = new Map();
    for (const [key, evaluator] of Object.entries(evaluators)) {
        const hard = (hardConstraintKeys ?? []).includes(key);
        if (!evaluator.violations || (!hard && !evaluatorWeights[key])) continue;
        for (const timestamp of new Set(evaluator.violations({schedule}))) {
            result.set(timestamp, [...(result.get(timestamp) ?? []), {key, hard}]);
        }
    }
    return result;
};

export const fitnessReport = ({schedule}) => {
    let report = "Fitness evaluation: \n";
    let total = 0;
    report += map(evaluators, (evaluator, evaluatorName) => {
        const evaluatorFitness = evaluator.fitness({schedule});
        if (evaluatorFitness < 0 || evaluatorFitness > 1) {
            throw "Fitness should be between 0 and 1. " + evaluatorName + " gave " + evaluatorFitness;
        }
        total += (evaluatorWeights[evaluatorName] ?? 0) * evaluatorFitness;
        return evaluatorName + ": " + evaluatorFitness + ",\n";
    }).join('');
    report += "Total fitness: " + total + "\n";
    return report;
}
