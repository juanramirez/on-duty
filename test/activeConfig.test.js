/*
  The configuration a calculation runs with comes from ONDUTY_CONFIG_JSON when it is set (the server forks one worker per job, with
  the requesting user's configuration) and from config/*.js otherwise (CLI, local development).
*/
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {smallConfig} from './helpers.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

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

    // Regression: a criterion without a weight (the default config has none for commonNotConsecutiveWeekdays, i.e. it is switched off)
    // made every score NaN, so the algorithm could not tell a good schedule from a bad one
    it('scores a schedule with a number even when some criteria have no weight', () => {
        const script = `
            import {fitness} from './lib/evaluators/index.js';
            import {createSchedule} from './lib/schedule/random-factory.js';
            const random = () => 0.5;
            const schedule = createSchedule({monthTimestamp: Date.UTC(2026, 11, 1) / 1000, randomGenerator: {random}});
            console.log(JSON.stringify({score: fitness({schedule})}));`;

        for (const config of [null, smallConfig([['ann', 'Ann'], ['bob', 'Bob']])]) {
            expect(Number.isFinite(inChildProcess(config, script).score)).toBe(true);
        }
    });
});
