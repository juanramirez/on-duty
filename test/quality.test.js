import {qualityOf} from '../lib/utils/quality.js';

const weights = {hardA: 49.5, hardB: 49.5, softA: 0.02, softB: 0.014};
const hardKeys = ['hardA', 'hardB'];

describe('qualityOf', () => {
    it('is the share of the soft weight earned once the hard constraints are met', () => {
        expect(qualityOf({score: 99, hardConstraintsMet: true, weights, hardKeys})).toBeCloseTo(0, 6);
        expect(qualityOf({score: 99.017, hardConstraintsMet: true, weights, hardKeys})).toBeCloseTo(0.5, 6);
        expect(qualityOf({score: 99.034, hardConstraintsMet: true, weights, hardKeys})).toBeCloseTo(1, 6);
    });

    // The point of the metric: a 99.0285 that a person reads as "99.03, done" is a distribution that earned ~84% of what it could
    it('turns scores that look identical to two decimals into clearly different qualities', () => {
        const low = qualityOf({score: 99.0261, hardConstraintsMet: true, weights, hardKeys});
        const high = qualityOf({score: 99.0285, hardConstraintsMet: true, weights, hardKeys});

        expect(high - low).toBeGreaterThan(0.05);
    });

    it('is null while a hard constraint is broken, whatever the score is', () => {
        expect(qualityOf({score: 99.03, hardConstraintsMet: false, weights, hardKeys})).toBeNull();
    });

    it('is null when there is no soft criterion to earn, or no valid score', () => {
        expect(qualityOf({score: 99, hardConstraintsMet: true, weights: {hardA: 99}, hardKeys: ['hardA']})).toBeNull();
        expect(qualityOf({score: NaN, hardConstraintsMet: true, weights, hardKeys})).toBeNull();
    });

    it('never leaves 0..1', () => {
        expect(qualityOf({score: 120, hardConstraintsMet: true, weights, hardKeys})).toBe(1);
        expect(qualityOf({score: 50, hardConstraintsMet: true, weights, hardKeys})).toBe(0);
    });
});
