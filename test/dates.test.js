import {fromUnixTime, isAfter, isBefore, isSameDay} from 'date-fns';
import {timestampDayIsBetween} from '../lib/utils/dates.js';
import {dayKey} from '../lib/utils/day-key.js';
import {getDoctorFreeWeekends, getWeekends} from '../lib/utils/weekdays.js';
import {getOnDutyDoctorId} from '../lib/utils/schedule.js';

// The way it was written before it was made fast (it dominated the time of a calculation): the reference for the quick one
const reference = ({timestamp, range: {startTimestamp, endTimestamp}}) =>
    (isSameDay(fromUnixTime(timestamp), fromUnixTime(startTimestamp)) || isAfter(fromUnixTime(timestamp), fromUnixTime(startTimestamp))) &&
    (isSameDay(fromUnixTime(timestamp), fromUnixTime(endTimestamp)) || isBefore(fromUnixTime(timestamp), fromUnixTime(endTimestamp)));

const unix = (...args) => Math.floor(new Date(...args).getTime() / 1000);

describe('timestampDayIsBetween', () => {
    const weekend = {startTimestamp: unix(2026, 11, 4, 0, 0, 0), endTimestamp: unix(2026, 11, 6, 23, 59, 59)};

    it.each([
        ['the first second of the first day', unix(2026, 11, 4, 0, 0, 0), true],
        ['the last second of the last day', unix(2026, 11, 6, 23, 59, 59), true],
        ['a day in the middle', unix(2026, 11, 5, 12, 0, 0), true],
        ['the last second of the day before', unix(2026, 11, 3, 23, 59, 59), false],
        ['the first second of the day after', unix(2026, 11, 7, 0, 0, 0), false]
    ])('%s', (_, timestamp, expected) => {
        expect(timestampDayIsBetween({timestamp, range: weekend})).toBe(expected);
    });

    it('agrees with the slow version, also around the changes of daylight saving time', () => {
        // random instants within three months that include both clock changes of 2026 and the edges of days
        let seed = 12345;
        const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
        const from = unix(2026, 2, 1), span = unix(2026, 10, 31) - from;
        const edges = [0, 1, 3600, 7199, 7200, 82800, 86399];
        const instant = () => random() < 0.3 ? from + Math.floor(random() * 92) * 86400 + edges[Math.floor(random() * edges.length)] : from + Math.floor(random() * span);
        for (let i = 0; i < 5000; i++) {
            const a = instant(), b = instant();
            const args = {timestamp: instant(), range: {startTimestamp: Math.min(a, b), endTimestamp: Math.max(a, b)}};
            expect(timestampDayIsBetween(args)).toBe(reference(args));
        }
    });
});

describe('getOnDutyDoctorId', () => {
    const schedule = [4, 5, 6].map((day, i) => ({timestamp: unix(2026, 11, day, 0, 0, 0), doctorId: `d${i}`}));

    it('finds the doctor of the day wanted, whatever the time of day of the timestamps', () => {
        expect(getOnDutyDoctorId({timestamp: unix(2026, 11, 5, 23, 59, 59), schedule})).toBe('d1');
        expect(getOnDutyDoctorId({timestamp: unix(2026, 11, 4, 0, 0, 1), schedule})).toBe('d0');
    });

    it('returns null for a day that is not in the schedule', () => {
        expect(getOnDutyDoctorId({timestamp: unix(2026, 11, 7, 0, 0, 0), schedule})).toBeNull();
    });

    it('tells days apart like date-fns does', () => {
        for (let i = 0; i < 3000; i++) {
            const a = unix(2026, 2, 1) + i * 86399, b = a + (i % 7) * 3600;
            expect(dayKey(a) === dayKey(b)).toBe(isSameDay(fromUnixTime(a), fromUnixTime(b)));
        }
    });
});

describe('getDoctorFreeWeekends', () => {
    // December 2026, one doctor per day in turn
    const days = Array.from({length: 31}, (_, i) => unix(2026, 11, i + 1, 0, 0, 0));
    const scheduleOf = (doctors) => days.map((timestamp, i) => ({timestamp, doctorId: doctors[i % doctors.length]}));

    // Counted the long way, from the weekends' own limits
    const freeWeekends = (doctorId, schedule) => getWeekends({schedule}).filter(({startTimestamp, endTimestamp}) =>
        !schedule.some(entry => entry.doctorId === doctorId && dayKey(entry.timestamp) >= dayKey(startTimestamp) && dayKey(entry.timestamp) <= dayKey(endTimestamp))).length;

    it('counts the weekends without a duty of the doctor', () => {
        const schedule = scheduleOf(['a', 'b', 'c']);
        for (const doctorId of ['a', 'b', 'c', 'nobody']) {
            expect(getDoctorFreeWeekends({doctorId, schedule})).toBe(freeWeekends(doctorId, schedule));
        }
        expect(getDoctorFreeWeekends({doctorId: 'nobody', schedule})).toBe(getWeekends({schedule}).length);
    });

    // Regression guard of the cache kept per schedule: a different schedule must never get the answer of another one
    it('does not mix up two schedules, nor give a stale answer when asked again', () => {
        const first = scheduleOf(['a', 'b']);
        const second = scheduleOf(['a', 'a']);
        const answers = () => [getDoctorFreeWeekends({doctorId: 'b', schedule: first}), getDoctorFreeWeekends({doctorId: 'b', schedule: second})];
        const before = answers();
        expect(before).toEqual([freeWeekends('b', first), freeWeekends('b', second)]);
        expect(before[0]).not.toBe(before[1]);
        expect(answers()).toEqual(before);
    });
});
