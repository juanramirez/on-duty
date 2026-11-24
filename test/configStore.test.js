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
