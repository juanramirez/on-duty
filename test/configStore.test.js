import {normalizeConfig} from '../lib/config-store.js';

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
