import {cpSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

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

// A copy of config/ in a temporary folder, for tests that save the local configuration (they must never rewrite the real files).
// It needs its own package.json so that Node reads its .js files as modules; remove it with rmSync when done.
export const copyConfigDir = () => {
    const copy = mkdtempSync(join(tmpdir(), 'onduty-config-'));
    cpSync(fileURLToPath(new URL('../config/', import.meta.url)), copy, {recursive: true});
    writeFileSync(join(copy, 'package.json'), '{"type": "module"}\n');
    return copy;
};
