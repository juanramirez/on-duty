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
});
