import {getConfigWarningsFor, normalizeConfig} from '../lib/config-store.js';

describe('stagnation settings in the configuration', () => {
    it('are filled with the defaults when a stored configuration does not have them', () => {
        const {algorithm} = normalizeConfig({algorithm: {}});

        expect(algorithm.stagnationGenerations).toBe(50);
        expect(algorithm.stagnationEpsilon).toBe(0.0005);
    });

    it('keep the values the person chose, including 0 to turn the early stop off', () => {
        const {algorithm} = normalizeConfig({algorithm: {stagnationGenerations: 0, stagnationEpsilon: 0.01}});

        expect(algorithm.stagnationGenerations).toBe(0);
        expect(algorithm.stagnationEpsilon).toBe(0.01);
    });
});

describe('warnings about a configuration that can be saved', () => {
    const consecutive = ['commonNotConsecutiveWeekdays'];

    // A Saturday, a Sunday and the Monday after must be three different doctors: two can never do it, in any month
    it('says two doctors are too few while the rule against consecutive duty days is on', () => {
        expect(getConfigWarningsFor({doctors: [{id: 'a'}, {id: 'b'}], algorithm: {hardConstraintKeys: consecutive}}))
            .toEqual([{code: 'too-few-doctors-for-consecutive-rule', doctors: 2}]);
    });

    it('says nothing with three doctors, or when the rule is off', () => {
        expect(getConfigWarningsFor({doctors: [{id: 'a'}, {id: 'b'}, {id: 'c'}], algorithm: {hardConstraintKeys: consecutive}})).toEqual([]);
        expect(getConfigWarningsFor({doctors: [{id: 'a'}, {id: 'b'}], algorithm: {hardConstraintKeys: ['personalNotAvailableDates']}})).toEqual([]);
        expect(getConfigWarningsFor({doctors: [{id: 'a'}, {id: 'b'}], algorithm: {}})).toEqual([]);
    });
});

describe('where the local configuration is saved', () => {
    it('saves into the folder it is given and leaves config/*.js alone', async () => {
        const {readFileSync, rmSync} = await import('node:fs');
        const {fileURLToPath, pathToFileURL} = await import('node:url');
        const {createLocalStore} = await import('../lib/user-config-store.js');
        const {copyConfigDir} = await import('./helpers.js');

        const real = fileURLToPath(new URL('../config/', import.meta.url));
        const copy = copyConfigDir();
        const before = readFileSync(`${real}algorithm.js`, 'utf8');

        try {
            const store = createLocalStore({dir: pathToFileURL(`${copy}/`)});
            const config = await store.get();      // (reading it back after saving is not possible here: Jest caches the modules it imported)
            const saved = await store.save('local', {...config, algorithm: {...config.algorithm, populationSize: config.algorithm.populationSize + 1}});

            expect(readFileSync(`${copy}/algorithm.js`, 'utf8')).toContain(`populationSize = ${saved.algorithm.populationSize};`);
            expect(readFileSync(`${real}algorithm.js`, 'utf8')).toBe(before);
        } finally {
            rmSync(copy, {recursive: true, force: true});
        }
    });
});
