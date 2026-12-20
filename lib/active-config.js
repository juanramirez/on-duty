// The configuration a calculation runs with, read once per process.
//
// A schedule is always calculated in its own process (the CLI, or a worker forked by the server for one job), so this module is
// the single place where "whose configuration is this?" is decided:
//  - the server forks the worker with ONDUTY_CONFIG_JSON = the requesting user's configuration;
//  - without it (CLI, local development) the configuration comes from config/*.js.
// The weekday rules are not user-editable and always come from config/weekdays.js.
import {notConsecutiveWeekdays, weekendDays} from '../config/weekdays.js';
import {loadFileConfig} from './file-config.js';

const config = process.env.ONDUTY_CONFIG_JSON ? JSON.parse(process.env.ONDUTY_CONFIG_JSON) : await loadFileConfig();

export const doctors = config.doctors ?? [];
export const notAvailableDates = config.dates?.notAvailableDates ?? {};
export const desiredDutyDates = config.dates?.desiredDutyDates ?? {};
export const desiredFreeDates = config.dates?.desiredFreeDates ?? {};
export const dutyDaysOffset = config.offsets ?? {};
export const {
    elitism, generationLimit, mutationProbability, mutationAggresivity, populationSize, stopScore,
    tournamentSelectionRatio, islandOptions, offsetRatio, evaluatorWeights, hardConstraintKeys
} = config.algorithm;
// Stop early when the best score has not improved by stagnationEpsilon in stagnationGenerations generations (0 turns it off).
// Configurations saved before these settings existed get the defaults.
export const stagnationGenerations = config.algorithm.stagnationGenerations ?? 50;
export const stagnationEpsilon = config.algorithm.stagnationEpsilon ?? 0.0005;
export {notConsecutiveWeekdays, weekendDays};
