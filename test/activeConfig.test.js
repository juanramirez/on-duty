/*
  The configuration a calculation runs with comes from ONDUTY_CONFIG_JSON when it is set (the server forks one worker per job, with
  the requesting user's configuration) and from config/*.js otherwise (CLI, local development).
*/
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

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

const inChildProcess = (config, script) =>
    JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: ROOT,
        env: {...process.env, ...(config ? {ONDUTY_CONFIG_JSON: JSON.stringify(config)} : {})},
        encoding: 'utf8'
    }).trim().split('\n').pop());

describe('active configuration', () => {
    it('is the one in ONDUTY_CONFIG_JSON when the process is started with it', () => {
        const config = smallConfig([['ann', 'Ann'], ['bob', 'Bob']]);
        const seen = inChildProcess(config, `
            import {doctors, populationSize, generationLimit} from './lib/active-config.js';
            import {doctorIds} from './lib/utils/doctors.js';
            console.log(JSON.stringify({doctors: doctors.map(d => d.id), ids: doctorIds, populationSize, generationLimit}));`);

        expect(seen).toEqual({doctors: ['ann', 'bob'], ids: ['ann', 'bob'], populationSize: 10, generationLimit: 2});
    });

    it('calculates a schedule with only the doctors of that configuration', () => {
        const seen = inChildProcess(smallConfig([['ann', 'Ann'], ['bob', 'Bob'], ['cat', 'Cat']]), `
            import {generateSchedule, serializeSchedule} from './lib/scheduler.js';
            import {parseMonth} from './lib/utils/month.js';
            const result = await generateSchedule({monthTimestamp: parseMonth({month: '2026-12'})});
            const days = serializeSchedule({schedule: result.schedule});
            console.log(JSON.stringify({days: days.length, doctors: [...new Set(days.map(d => d.doctor.id))].sort()}));`);

        expect(seen.days).toBe(31);
        expect(seen.doctors).toEqual(['ann', 'bob', 'cat']);
    });

    it('falls back to config/*.js (the CLI and local development) when there is no JSON', () => {
        const seen = inChildProcess(null, `
            import {doctors} from './lib/active-config.js';
            import {doctors as fromFile} from './config/doctors.js';
            console.log(JSON.stringify({same: JSON.stringify(doctors) === JSON.stringify(fromFile), n: doctors.length}));`);

        expect(seen.same).toBe(true);
        expect(seen.n).toBeGreaterThan(0);
    });
});
