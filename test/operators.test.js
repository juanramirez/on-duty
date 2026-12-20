import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createUserConfigStore} from '../lib/user-config-store.js';
import {createMemoryBackend} from '../lib/stores/memory.js';
import {smallConfig} from './helpers.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Regression: with a single doctor the mutation looked for "a different doctor" in a loop that never ended, so a calculation
// for a configuration with one doctor kept a worker at 100% CPU for ever (on a shared server, anybody could do that).
describe('a configuration with a single doctor', () => {
    it('does not hang the mutation', () => {
        const script = `
            import {mutate} from './lib/operators/mutation.js';
            const schedule = [{timestamp: 1, doctorId: 'ann'}, {timestamp: 2, doctorId: 'ann'}];
            const randomGenerator = {random: () => 0.1};
            console.log(JSON.stringify(mutate({schedule, mutationProbability: 1, mutationAggresivity: 1, randomGenerator})));`;
        const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
            cwd: ROOT, timeout: 15000, encoding: 'utf8', env: {...process.env, ONDUTY_CONFIG_JSON: JSON.stringify(smallConfig([['ann', 'Ann']]))}
        });

        expect(JSON.parse(out).map(d => d.doctorId)).toEqual(['ann', 'ann']);
    });

    it('is not accepted as a configuration: a schedule needs at least two doctors', async () => {
        const store = createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => smallConfig([['ann', 'Ann'], ['bob', 'Bob']])});

        await expect(store.save('u1', smallConfig([['ann', 'Ann']]))).rejects.toMatchObject({details: ['doctors: a schedule needs at least two doctors']});
    });
});
