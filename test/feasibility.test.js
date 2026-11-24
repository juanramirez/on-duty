import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkFeasibility, checkFeasibilityOfDays, monthDays} from '../lib/feasibility.js';
import {parseMonth} from '../lib/utils/month.js';
import {notConsecutiveWeekdays} from '../config/weekdays.js';
import {smallConfig} from './helpers.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ALL_HARD = ['commonNotConsecutiveWeekdays', 'personalNotAvailableDates', 'personalNotAvailableWeekdays'];

// n consecutive days starting on a given weekday (dates are only labels here; `key` is what the unavailable dates are matched on)
const days = (count, startWeekday = 'Mon') => Array.from({length: count}, (_, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, '0')}`, key: 20261201 + i, weekday: WEEK[(WEEK.indexOf(startWeekday) + i) % 7]
}));
const doctor = (id, notAvailableWeekdays = []) => ({id, name: id.toUpperCase(), notAvailableWeekdays});
const ddmmyyyy = (index) => `${String(index + 1).padStart(2, '0')}/12/2026`;

describe('feasibility of the hard constraints', () => {
    it('is feasible when there is room', () => {
        expect(checkFeasibilityOfDays({days: days(10), doctors: [doctor('a'), doctor('b'), doctor('c')], hardConstraintKeys: ALL_HARD}).feasible).toBe(true);
    });

    // Sat, Sun, Mon: Mon cannot repeat the doctor of Sat or of Sun, so a weekend needs three different doctors
    it('is not with two doctors once a weekend is followed by a Monday', () => {
        const two = [doctor('a'), doctor('b')];

        expect(checkFeasibilityOfDays({days: days(3, 'Sat'), doctors: two, hardConstraintKeys: ALL_HARD}).feasible).toBe(false);
        expect(checkFeasibilityOfDays({days: days(5, 'Mon'), doctors: two, hardConstraintKeys: ALL_HARD}).feasible).toBe(true);
    });

    it('is not when a day has nobody available, and says which day', () => {
        const result = checkFeasibilityOfDays({
            days: days(7), doctors: [doctor('a', ['Wed']), doctor('b', ['Wed'])], hardConstraintKeys: ALL_HARD
        });

        expect(result.feasible).toBe(false);
        expect(result.firstFailure).toEqual({date: '2026-12-03', weekday: 'Wed', kind: 'nobody-available'});
        expect(result.emptyDays).toEqual([{date: '2026-12-03', weekday: 'Wed'}]);
    });

    it('is not when a doctor is unavailable on a date and he is the only one', () => {
        const result = checkFeasibilityOfDays({
            days: days(5), doctors: [doctor('a')], unavailableDates: {a: [ddmmyyyy(2)]}, hardConstraintKeys: ['personalNotAvailableDates']
        });

        expect(result.feasible).toBe(false);
        expect(result.firstFailure.date).toBe('2026-12-03');
    });

    it('is not when the only doctors available on two consecutive days are the same one (a conflict, not an empty day)', () => {
        // Sat and Sun: Sun cannot follow Sat for the same doctor. Only A can do Sat, only A can do Sun.
        const result = checkFeasibilityOfDays({
            days: days(2, 'Sat'),
            doctors: [doctor('a'), doctor('b', ['Sat', 'Sun'])],
            hardConstraintKeys: ALL_HARD
        });

        expect(result.feasible).toBe(false);
        expect(result.firstFailure).toEqual({date: '2026-12-02', weekday: 'Sun', kind: 'conflict'});
        expect(result.days.map(day => day.available)).toEqual([['a'], ['a']]);
        expect(result.emptyDays).toEqual([]);
    });

    it('is not with a single doctor, because he cannot do two days in a row', () => {
        expect(checkFeasibilityOfDays({days: days(3), doctors: [doctor('a')], hardConstraintKeys: ALL_HARD}).feasible).toBe(false);
    });

    it('only looks at the hard constraints that are switched on', () => {
        const input = {days: days(3), doctors: [doctor('a')]};

        expect(checkFeasibilityOfDays({...input, hardConstraintKeys: []}).feasible).toBe(true);
        expect(checkFeasibilityOfDays({...input, hardConstraintKeys: ['personalNotAvailableWeekdays']}).feasible).toBe(true);
        expect(checkFeasibilityOfDays({...input, hardConstraintKeys: ['commonNotConsecutiveWeekdays']}).feasible).toBe(false);
    });

    it('says "unknown" instead of taking forever when the problem is too big', () => {
        const doctors = Array.from({length: 400}, (_, i) => doctor(`d${i}`));

        expect(checkFeasibilityOfDays({days: days(31), doctors, hardConstraintKeys: ALL_HARD})).toEqual({feasible: null, reason: 'too-large'});
    });

    // The answer has to be the truth: compare it with trying every possible schedule, on many small random cases
    it('agrees with trying every possible schedule', () => {
        let seed = 7;
        const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
        let feasibleCases = 0;

        for (let round = 0; round < 150; round++) {
            const count = 4 + Math.floor(random() * 4);
            const n = 2 + Math.floor(random() * 2);
            const doctors = Array.from({length: n}, (_, i) =>
                doctor(`d${i}`, WEEK.filter(() => random() < 0.12)));
            const unavailableDates = Object.fromEntries(doctors.map(({id}) =>
                [id, Array.from({length: count}, (_, i) => i).filter(() => random() < 0.2).map(ddmmyyyy)]));
            const input = {days: days(count, WEEK[Math.floor(random() * 7)]), doctors, unavailableDates, hardConstraintKeys: ALL_HARD};

            const answer = checkFeasibilityOfDays(input).feasible;
            const brute = bruteForce(input);
            if (brute) feasibleCases++;

            expect(answer).toBe(brute);
        }
        // the comparison is only worth something if both outcomes were exercised
        expect(feasibleCases).toBeGreaterThan(20);
        expect(feasibleCases).toBeLessThan(130);
    });

    it('uses the month the way schedules are created, with its real weekdays', () => {
        const monthTimestamp = parseMonth({month: '2026-12'});
        const december = monthDays({monthTimestamp});

        expect(december).toHaveLength(31);
        expect(december[0]).toMatchObject({date: '2026-12-01', weekday: 'Tue'});
        expect(checkFeasibility({
            monthTimestamp,
            config: {...smallConfig([['ann', 'Ann'], ['bob', 'Bob'], ['cat', 'Cat']]), algorithm: {hardConstraintKeys: ALL_HARD}}
        }).feasible).toBe(true);
        expect(checkFeasibility({
            monthTimestamp,
            config: {...smallConfig([['ann', 'Ann']]), algorithm: {hardConstraintKeys: ALL_HARD}}
        }).feasible).toBe(false);
    });
});

// Brute force with the same rules, written independently: a doctor cannot do a day if he did the latest day of a listed weekday
function bruteForce({days: list, doctors, unavailableDates, hardConstraintKeys}) {
    const hard = new Set(hardConstraintKeys);
    const latestBefore = (index, weekday) => {
        for (let back = 0; back <= 7; back++) {
            const at = index - back;
            if (at < 0) return -1;
            if (list[at].weekday === weekday) return at;
        }
        return -1;
    };
    const allowed = (schedule, index, d) => {
        if (hard.has('personalNotAvailableWeekdays') && doctors[d].notAvailableWeekdays.includes(list[index].weekday)) return false;
        if (hard.has('personalNotAvailableDates') && (unavailableDates[doctors[d].id] ?? []).includes(ddmmyyyy(index))) return false;
        if (hard.has('commonNotConsecutiveWeekdays')) {
            for (const weekday of notConsecutiveWeekdays[list[index].weekday]) {
                const at = latestBefore(index, weekday);
                if (at >= 0 && schedule[at] === d) return false;
            }
        }
        return true;
    };
    const search = (schedule, index) => {
        if (index === list.length) return true;
        for (let d = 0; d < doctors.length; d++) {
            if (!allowed(schedule, index, d)) continue;
            schedule[index] = d;
            if (search(schedule, index + 1)) return true;
        }
        return false;
    };
    return search([], 0);
}

// The point of the check is to promise what the real evaluators will say: a schedule it builds must score 1 on each hard constraint.
describe('feasibility versus the real evaluators', () => {
    const witnessFitness = (config) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
        import {checkFeasibility} from './lib/feasibility.js';
        import {fitness as notConsecutive} from './lib/evaluators/common-not-consecutive-weekdays.js';
        import {fitness as notAvailableDates} from './lib/evaluators/personal-not-available-dates.js';
        import {fitness as notAvailableWeekdays} from './lib/evaluators/personal-not-available-weekdays.js';
        import {monthDays} from './lib/feasibility.js';
        const config = JSON.parse(process.env.ONDUTY_CONFIG_JSON);
        const monthTimestamp = Math.floor(Date.UTC(2026, 11, 1) / 1000);
        const result = checkFeasibility({config, monthTimestamp, withWitness: true});
        const schedule = monthDays({monthTimestamp}).map((day, i) => ({timestamp: day.timestamp, doctorId: result.witness[i]}));
        console.log(JSON.stringify({feasible: result.feasible, fitness: [notConsecutive, notAvailableDates, notAvailableWeekdays].map(f => f({schedule}))}));`], {
        cwd: ROOT, env: {...process.env, ONDUTY_CONFIG_JSON: JSON.stringify(config)}, encoding: 'utf8'
    }).trim().split('\n').pop());

    const december = (index) => String(index + 1).padStart(2, '0') + '/12/2026';
    const tight = (doctors, unavailable, weekdays = {}) => {
        const config = smallConfig(doctors);
        config.algorithm.hardConstraintKeys = ALL_HARD;
        config.dates.notAvailableDates = unavailable;
        config.doctors.forEach(entry => { entry.notAvailableWeekdays = weekdays[entry.id] ?? []; });
        return config;
    };

    it.each([
        ['an easy month', tight([['ann', 'Ann'], ['bob', 'Bob'], ['cat', 'Cat']], {})],
        ['a month with many dates unavailable', tight([['ann', 'Ann'], ['bob', 'Bob'], ['cat', 'Cat'], ['dan', 'Dan']], {
            ann: [1, 2, 3, 8, 9, 15, 16, 17, 22].map(december), bob: [4, 5, 6, 10, 11, 18, 19, 24].map(december), cat: [12, 13, 25, 26].map(december)
        })],
        ['doctors who cannot work some weekdays', tight([['ann', 'Ann'], ['bob', 'Bob'], ['cat', 'Cat'], ['dan', 'Dan']], {}, {ann: ['Sat', 'Sun'], bob: ['Mon', 'Tue'], cat: ['Fri']})]
    ])('the schedule it builds for %s satisfies every hard constraint', (_, config) => {
        const outcome = witnessFitness(config);

        expect(outcome.feasible).toBe(true);
        expect(outcome.fitness).toEqual([1, 1, 1]);
    });
});
