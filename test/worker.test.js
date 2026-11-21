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
        const timeout = new Promise(resolve => setTimeout(() => resolve('still running'), 45000));
        worker.send({type: 'start', monthTimestamp: Math.floor(Date.UTC(2026, 11, 1) / 1000)});

        const outcome = await Promise.race([exited, timeout]);
        worker.kill();

        expect(messages.at(-1)).toBe('completed');
        expect(outcome).toBe(0);
    }, 60000);
});
