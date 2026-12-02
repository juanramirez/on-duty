import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {smallConfig} from './helpers.js';

const WORKER = fileURLToPath(new URL('../lib/schedule-worker.js', import.meta.url));

// Regression: the worker stayed alive after sending its result (its IPC channel kept it open), leaving one idle process per job
describe('schedule worker', () => {
    it('sends the outcome of its one job and then exits', async () => {
        const worker = fork(WORKER, [], {stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {...process.env, ONDUTY_CONFIG_JSON: JSON.stringify(smallConfig([['ann', 'Ann'], ['bob', 'Bob']]))}});
        const messages = [];
        worker.on('message', message => messages.push(message.type));
        const exited = new Promise(resolve => worker.on('exit', code => resolve(code)));
        let timer;
        const timeout = new Promise(resolve => { timer = setTimeout(() => resolve('still running'), 45000); });
        worker.send({type: 'start', monthTimestamp: Math.floor(Date.UTC(2026, 11, 1) / 1000)});

        const outcome = await Promise.race([exited, timeout]);
        clearTimeout(timer);
        worker.kill();

        expect(messages.at(-1)).toBe('completed');
        expect(outcome).toBe(0);
    }, 60000);

    // The webapp estimates the time left from the first evaluations, so they have to be reported before the first generation ends
    it('reports the evaluation progress of the first generation before its first generation is done', async () => {
        const worker = fork(WORKER, [], {stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {...process.env, ONDUTY_CONFIG_JSON: JSON.stringify(smallConfig([['ann', 'Ann'], ['bob', 'Bob']]))}});
        const progresses = [];
        worker.on('message', message => message.type === 'progress' && progresses.push(message.progress));
        const exited = new Promise(resolve => worker.on('exit', resolve));
        worker.send({type: 'start', monthTimestamp: Math.floor(Date.UTC(2026, 11, 1) / 1000)});
        await exited;

        const first = progresses.find(progress => progress.phase === 'evolving');
        expect(first.evalCurrent).toBeGreaterThan(0);
        expect(first.current).toBe(0);
        expect(first.total).toBeGreaterThan(0);
    }, 60000);

    // With a limit of 200 generations and a score that cannot improve by 1000 points, the run has to end by itself after the window
    it('stops by itself when the best score stagnates, and says why', async () => {
        const config = smallConfig([['ann', 'Ann'], ['bob', 'Bob']]);
        config.algorithm = {...config.algorithm, generationLimit: 200, stagnationGenerations: 3, stagnationEpsilon: 1000};
        const worker = fork(WORKER, [], {stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {...process.env, ONDUTY_CONFIG_JSON: JSON.stringify(config)}});
        let outcome;
        worker.on('message', message => message.type === 'completed' && (outcome = message.result));
        const exited = new Promise(resolve => worker.on('exit', resolve));
        worker.send({type: 'start', monthTimestamp: Math.floor(Date.UTC(2026, 11, 1) / 1000)});
        await exited;

        expect(outcome.stopReason).toBe('stagnation');
        expect(outcome.generation).toBeLessThan(10);
        // The outcome also says what the score cannot: the hard constraints (none in this tiny configuration) and the quality of the rest
        expect(outcome.hardConstraintsMet).toBe(true);
        expect(outcome.quality).toBeGreaterThanOrEqual(0);
        expect(outcome.quality).toBeLessThanOrEqual(1);
    }, 60000);

    it('with the stagnation stop turned off, runs to the generation limit', async () => {
        const config = smallConfig([['ann', 'Ann'], ['bob', 'Bob']]);
        config.algorithm = {...config.algorithm, generationLimit: 6, stagnationGenerations: 0};
        const worker = fork(WORKER, [], {stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {...process.env, ONDUTY_CONFIG_JSON: JSON.stringify(config)}});
        let outcome;
        worker.on('message', message => message.type === 'completed' && (outcome = message.result));
        const exited = new Promise(resolve => worker.on('exit', resolve));
        worker.send({type: 'start', monthTimestamp: Math.floor(Date.UTC(2026, 11, 1) / 1000)});
        await exited;

        expect(outcome.stopReason).toBe('generation-limit');
        expect(outcome.generation).toBeGreaterThanOrEqual(6);
    }, 60000);

    // Regression: when the islands exchange individuals the library scrambles each island's order, its elite is then not the best, and the
    // best score of a generation could go down (by up to a whole point). The best score shown, and the schedule returned, are the best ever seen.
    it('never reports a best score lower than one it already reported, and returns the best schedule it found', async () => {
        const config = smallConfig([['ann', 'Ann'], ['bob', 'Bob'], ['cat', 'Cat'], ['dan', 'Dan']]);
        config.algorithm = {
            ...config.algorithm, populationSize: 40, generationLimit: 40, elitism: 0.05, stagnationGenerations: 0,
            islandOptions: {islands: 3, migration: 0.25, epoch: 1}      // exchanging in every generation makes the old behaviour show up almost surely
        };
        const worker = fork(WORKER, [], {stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {...process.env, ONDUTY_CONFIG_JSON: JSON.stringify(config)}});
        const reported = [];
        let outcome;
        worker.on('message', message => {
            if (message.type === 'progress' && typeof message.progress.bestScore === 'number') reported.push(message.progress.bestScore);
            if (message.type === 'completed') outcome = message.result;
        });
        const exited = new Promise(resolve => worker.on('exit', resolve));
        worker.send({type: 'start', monthTimestamp: Math.floor(Date.UTC(2026, 11, 1) / 1000)});
        await exited;

        expect(reported.length).toBeGreaterThan(30);
        reported.forEach((score, i) => i > 0 && expect(score).toBeGreaterThanOrEqual(reported[i - 1]));
        expect(outcome.score).toBe(Math.max(...reported));
    }, 120000);

    // The calendar rings the duties that break a constraint: red for hard ones, yellow for soft ones
    it('marks each duty with the constraints it breaks, saying which of them are hard', async () => {
        const config = smallConfig([['ann', 'Ann'], ['bob', 'Bob']]);
        const december = Array.from({length: 31}, (_, i) => `${String(i + 1).padStart(2, '0')}/12/2026`);
        config.dates.notAvailableDates = {ann: december};
        config.algorithm = {...config.algorithm, hardConstraintKeys: ['personalNotAvailableDates']};
        const worker = fork(WORKER, [], {stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {...process.env, ONDUTY_CONFIG_JSON: JSON.stringify(config)}});
        let outcome;
        worker.on('message', message => message.type === 'completed' && (outcome = message.result));
        const exited = new Promise(resolve => worker.on('exit', resolve));
        worker.send({type: 'start', monthTimestamp: Math.floor(Date.UTC(2026, 11, 1) / 1000)});
        await exited;

        const keysOf = (duty, hard) => duty.violations.filter(violation => violation.hard === hard).map(violation => violation.key);
        const ann = outcome.schedule.filter(duty => duty.doctor.id === 'ann');
        const bob = outcome.schedule.filter(duty => duty.doctor.id === 'bob');
        ann.forEach(duty => expect(keysOf(duty, true)).toEqual(['personalNotAvailableDates']));
        bob.forEach(duty => expect(keysOf(duty, true)).toEqual([]));
        // Only two doctors in a month: Bob's duties that are within two days of another of his break the soft back-to-back rule
        const days = bob.map(duty => duty.timestamp);
        bob.forEach(duty => {
            const close = days.some(other => other !== duty.timestamp && Math.abs(other - duty.timestamp) <= 2 * 86400 + 3600);
            expect(keysOf(duty, false).includes('avoidBackToBack')).toBe(close);
        });
        expect(outcome.hardConstraintsMet).toBe(ann.length === 0);
    }, 60000);
});
