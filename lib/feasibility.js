// Can the hard constraints be met at all? Before spending minutes calculating, this answers it exactly and in a few milliseconds.
//
// The three hard constraints only look at one doctor per day and at the doctors of the previous one or two days:
//  - personalNotAvailableDates / personalNotAvailableWeekdays: which doctors may do which day;
//  - commonNotConsecutiveWeekdays: a doctor cannot do a day if he did the latest day of a weekday listed for it (Mon: Sat and Sun, Tue: Mon...).
// So the month is walked day by day keeping the set of possible "doctors of the last few days"; if that set becomes empty on some day,
// no schedule can satisfy the hard constraints. The rules are the ones of lib/evaluators/*; test/feasibility.test.js keeps both in step.
import {addDays, format, fromUnixTime, getDaysInMonth, getUnixTime, parse, startOfMonth} from 'date-fns';
import {notConsecutiveWeekdays as defaultNotConsecutiveWeekdays} from '../config/weekdays.js';

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MAX_WORK = 2e8; // transitions we are willing to try; beyond that the answer is "unknown" rather than a slow request

const keyOf = (date) => date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
const isoOf = (date) => format(date, 'yyyy-MM-dd');

// The days of the month the way createSchedule builds them
export const monthDays = ({monthTimestamp}) => {
    const first = startOfMonth(fromUnixTime(monthTimestamp));

    return Array.from({length: getDaysInMonth(fromUnixTime(monthTimestamp))}, (_, offset) => {
        const date = addDays(first, offset);
        return {date: isoOf(date), key: keyOf(date), weekday: format(date, 'EEE'), timestamp: getUnixTime(date)};
    });
};

// days: [{date, key, weekday}] in order; doctors: [{id, name, notAvailableWeekdays}]; unavailableDates: {doctorId: ['dd/MM/yyyy']}
// Answer: {feasible: true, witness?} | {feasible: false, firstFailure, days, emptyDays} | {feasible: null, reason} (too big to say)
export const checkFeasibilityOfDays = ({days, doctors, unavailableDates = {}, hardConstraintKeys = [], notConsecutiveWeekdays = defaultNotConsecutiveWeekdays, withWitness = false}) => {
    const hard = new Set(hardConstraintKeys);
    const n = doctors.length;

    const unavailableKeys = Object.fromEntries(Object.entries(unavailableDates).map(([doctorId, dates]) =>
        [doctorId, new Set(dates.map(formatted => keyOf(parse(formatted, 'dd/MM/yyyy', new Date()))))]));

    // How far back (in days) the previous duties that matter for day `index` are; offset 0 would be the day itself (never assignable)
    const offsetsOf = (index) => {
        if (!hard.has('commonNotConsecutiveWeekdays')) return [];
        const own = WEEK.indexOf(days[index].weekday);
        return [...new Set((notConsecutiveWeekdays[days[index].weekday] ?? []).map(weekday => (own - WEEK.indexOf(weekday) + 7) % 7))]
            .filter(offset => index - offset >= 0 || offset === 0);
    };

    const offsets = days.map((_, index) => offsetsOf(index));
    const available = days.map((day, index) => offsets[index].includes(0) ? [] : doctors.map((doctor, i) => i).filter(i => {
        const doctor = doctors[i];
        if (hard.has('personalNotAvailableDates') && unavailableKeys[doctor.id]?.has(day.key)) return false;
        if (hard.has('personalNotAvailableWeekdays') && (doctor.notAvailableWeekdays ?? []).includes(day.weekday)) return false;
        return true;
    }));

    const window = Math.max(0, ...offsets.flat());
    if (days.length * n ** (window + 1) > MAX_WORK) return {feasible: null, reason: 'too-large'};

    // A state is the doctors of the last `window` days (most recent first) as a number in base n + 1; n means "no such day yet".
    // The set of reachable states is a flag per possible state: a typed array and plain loops, because with 100 doctors this runs 30 million times.
    const base = n + 1;
    const powers = Array.from({length: window + 1}, (_, i) => base ** i);
    const size = window === 0 ? 1 : powers[window];
    const keep = window === 0 ? 1 : powers[window - 1];
    let states = new Uint8Array(size);
    states[Array.from({length: window}, (_, i) => n * powers[i]).reduce((a, b) => a + b, 0)] = 1;
    const parents = [];

    const failure = (index) => ({
        feasible: false,
        firstFailure: {date: days[index].date, weekday: days[index].weekday, kind: available[index].length === 0 ? 'nobody-available' : 'conflict'},
        days: days.slice(Math.max(0, index - window), index + 1).map((day, i) => ({
            date: day.date, weekday: day.weekday, available: available[Math.max(0, index - window) + i].map(d => doctors[d].id)
        })),
        emptyDays: days.filter((_, i) => available[i].length === 0).map(day => ({date: day.date, weekday: day.weekday}))
    });

    for (let index = 0; index < days.length; index++) {
        const next = new Uint8Array(size);
        const from = withWitness ? new Map() : null;
        const options = available[index];
        const divisors = offsets[index].map(offset => powers[offset - 1]);
        let reached = 0;

        for (let state = 0; state < size; state++) {
            if (!states[state]) continue;
            const blocked = divisors.map(divisor => Math.floor(state / divisor) % base);
            const shifted = base * (state % keep);

            for (let k = 0; k < options.length; k++) {
                const doctor = options[k];
                if (blocked.includes(doctor)) continue;
                const code = window === 0 ? 0 : doctor + shifted;
                if (!next[code]) {
                    next[code] = 1;
                    reached++;
                    from?.set(code, {state, doctor});
                }
            }
        }

        if (reached === 0) return failure(index);
        parents.push(from);
        states = next;
    }

    if (!withWitness) return {feasible: true};

    let code = states.indexOf(1);
    const witness = [];
    for (let index = days.length - 1; index >= 0; index--) {
        const {state, doctor} = parents[index].get(code);
        witness[index] = doctors[doctor].id;
        code = state;
    }

    return {feasible: true, witness};
};

// config: a user's configuration as the store gives it
export const checkFeasibility = ({config, monthTimestamp, withWitness = false}) =>
    checkFeasibilityOfDays({
        days: monthDays({monthTimestamp}),
        doctors: config.doctors ?? [],
        unavailableDates: config.dates?.notAvailableDates ?? {},
        hardConstraintKeys: config.algorithm?.hardConstraintKeys ?? [],
        withWitness
    });
