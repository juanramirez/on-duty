import {chargeFor, daysInMonth, priceFor} from '../lib/pricing.js';
import {LIMITS, limitErrors} from '../lib/limits.js';

const config = ({population = 1000, islands = 3, generations = 500, doctors = 10, criteria = 8} = {}) => ({
    doctors: Array.from({length: doctors}, (_, i) => ({id: `d${i}`})),
    algorithm: {
        populationSize: population, generationLimit: generations, islandOptions: {islands},
        evaluatorWeights: Object.fromEntries(Array.from({length: criteria}, (_, i) => [`c${i}`, 1]))
    }
});

describe('priceFor', () => {
    // Regression: the prices of the table in docs/fase-2-creditos.es.md (April has 30 days). The formula moved from the page to the
    // server and must not change by accident.
    it.each([
        ['normal (8 criteria)', {criteria: 8}, 2.55],
        ['reference (12 criteria)', {criteria: 12}, 3.0],
        ['long (3 million evaluations, 15 doctors, 10 criteria, 31 days)', {generations: 1000, doctors: 15, criteria: 10}, 4.39, '2026-12']
    ])('%s costs what the table says', (_name, options, expected, month = '2026-04') => {
        expect(priceFor({config: config(options), month})).toBe(expected);
    });

    it('is never below 1 credit, and is 0 only in the free tier', () => {
        expect(priceFor({config: config({population: 10, islands: 1, generations: 2, doctors: 2, criteria: 1}), month: '2026-04'})).toBe(1);
        expect(priceFor({config: config(), month: '2026-04', tier: 'free'})).toBe(0);
    });

    it('is sublinear: ten times the work is far from ten times the price', () => {
        const base = priceFor({config: config(), month: '2026-04'});
        const big = priceFor({config: config({generations: 5000}), month: '2026-04'});
        expect(big / base).toBeLessThan(3);
    });

    it('knows how many days a month has', () => {
        expect([daysInMonth('2026-02'), daysInMonth('2028-02'), daysInMonth('2026-12')]).toEqual([28, 29, 31]);
    });
});

describe('chargeFor (you pay what was calculated)', () => {
    // The examples of the document: price 3.04, limit 500
    it.each([
        ['stagnates early (57 of 500)', 57, 1],
        ['stagnates halfway (250 of 500)', 250, 1.52],
        ['cancelled at 10', 10, 1],
        ['reaches the limit', 500, 3.04],
        ['ran one generation past the limit', 501, 3.04]
    ])('%s', (_name, generations, expected) => {
        expect(chargeFor({price: 3.04, generations, generationLimit: 500})).toBe(expected);
    });

    it('charges nothing when there is no result, and never more than the reserve', () => {
        expect(chargeFor({price: 3.04, generations: null, generationLimit: 500})).toBe(0);
        expect(chargeFor({price: 3.04, generations: undefined, generationLimit: 500})).toBe(0);
        expect(chargeFor({price: 1, generations: 500, generationLimit: 500})).toBe(1);
        expect(chargeFor({price: 0, generations: 500, generationLimit: 500})).toBe(0);
    });
});

describe('limitErrors', () => {
    it('lets the reference run through', () => {
        expect(limitErrors(config())).toEqual([]);
    });

    it('stops anything above the caps, each one with its reason', () => {
        expect(limitErrors(config({population: 2001, generations: 10}))[0]).toMatch(/populationSize/);
        expect(limitErrors(config({islands: 5, population: 10, generations: 10}))[0]).toMatch(/islands/);
        expect(limitErrors(config({generations: 1001, population: 10}))[0]).toMatch(/generationLimit/);
    });

    it('caps the total work at 1,500,000 (decided 2026-11-27): 1000 × 3 × 500 passes, one more generation does not', () => {
        expect(limitErrors(config({generations: 500}))).toEqual([]);
        expect(limitErrors(config({generations: 501})).join()).toMatch(/1500000/);
        expect(LIMITS.totalWork).toBe(1_500_000);
    });
});
