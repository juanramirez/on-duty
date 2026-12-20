import {hasStagnated, shouldStopForStagnation} from '../lib/utils/stagnation.js';

describe('hasStagnated', () => {
    it('is false until there are more generations than the window', () => {
        expect(hasStagnated({history: [1, 1, 1], generations: 3, epsilon: 0.1})).toBe(false);
        expect(hasStagnated({history: [1, 1, 1, 1], generations: 3, epsilon: 0.1})).toBe(true);
    });

    it('is false while the best score still improves by at least epsilon within the window', () => {
        expect(hasStagnated({history: [1, 1, 1, 1.5], generations: 3, epsilon: 0.1})).toBe(false);
        expect(hasStagnated({history: [1, 1.05, 1.05, 1.05], generations: 3, epsilon: 0.1})).toBe(true);
    });

    // The best of a generation can dip a little (migration between islands); a dip must not look like an improvement or a regression
    it('compares the best of each window, not the last value', () => {
        expect(hasStagnated({history: [1, 2, 1.99, 1.98, 1.99], generations: 3, epsilon: 0.1})).toBe(true);
    });

    it('is turned off with 0 generations (or a missing value)', () => {
        expect(hasStagnated({history: [1, 1, 1, 1, 1], generations: 0, epsilon: 0.1})).toBe(false);
        expect(hasStagnated({history: [1, 1, 1, 1, 1], generations: undefined, epsilon: 0.1})).toBe(false);
    });
});

describe('shouldStopForStagnation', () => {
    const stagnated = {history: [1, 1, 1, 1], generations: 3, epsilon: 0.1};

    it('stops when the score has stagnated and the hard constraints are met', () => {
        expect(shouldStopForStagnation({...stagnated, hardConstraintsMet: () => true})).toBe(true);
    });

    it('keeps going while a hard constraint is broken, however long the score has been still', () => {
        expect(shouldStopForStagnation({...stagnated, hardConstraintsMet: () => false})).toBe(false);
    });

    it('does not check the hard constraints (it costs an evaluation) while the score is still improving', () => {
        let checks = 0;
        const hardConstraintsMet = () => ++checks && true;

        expect(shouldStopForStagnation({history: [1, 2, 3, 4], generations: 3, epsilon: 0.1, hardConstraintsMet})).toBe(false);
        expect(checks).toBe(0);
    });
});
