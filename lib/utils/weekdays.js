import {filter, isEmpty, map, once} from 'lodash-es';
import {differenceInDays, endOfDay, format, fromUnixTime, getUnixTime, startOfDay} from 'date-fns';
import {weekendDays} from "../active-config.js";
import {timestampDayIsBetween} from "./dates.js";
import {getDoctorDuties} from "./schedule.js";

export const weekdayFromDate = ({date}) =>
    format(date, 'EEE');

export const weekdayFromTimestamp = ({timestamp}) =>
    weekdayFromDate({date: fromUnixTime(timestamp)});

export const isWeekendDay = ({timestamp}) =>
    weekendDays.includes(weekdayFromTimestamp({timestamp}));

export const getWeekends = once(({schedule}) => {
    const scheduleTimestamps = map(schedule, ({timestamp}) => timestamp);

    let weekends = [];
    let startTimestamp = null;
    let endTimestamp = null;
    let latestTimestampWasWeekend = false;
    for (let timestamp of scheduleTimestamps) {
        if (!latestTimestampWasWeekend) {
            if (isWeekendDay({timestamp})) {
                startTimestamp = getUnixTime(startOfDay(fromUnixTime(timestamp)));
                endTimestamp = getUnixTime(endOfDay(fromUnixTime(timestamp)));
                latestTimestampWasWeekend = true;
            }
        } else {
            if (isWeekendDay({timestamp})) {
                endTimestamp = getUnixTime(endOfDay(fromUnixTime(timestamp)));
            } else {
                latestTimestampWasWeekend = false;
                if (differenceInDays(fromUnixTime(endTimestamp), fromUnixTime(startTimestamp)) >= 1) {
                    weekends.push({
                        startTimestamp,
                        endTimestamp
                    })
                }
            }
        }
    }

    return weekends;
});

const getWeekendSchedule = ({weekend, schedule}) =>
    filter(schedule, ({timestamp}) => timestampDayIsBetween({
        timestamp,
        range: weekend
    }));

// The part of the schedule that falls in each weekend. Every doctor and every evaluator asks for it for the same schedule, so it is kept
// per schedule (a WeakMap: it goes away with the schedule). Safe because schedules are never modified: crossover and mutation build new ones.
const weekendSchedulesOf = new WeakMap();
const getWeekendSchedules = ({schedule}) => {
    if (!weekendSchedulesOf.has(schedule)) {
        weekendSchedulesOf.set(schedule, map(getWeekends({schedule}), weekend => getWeekendSchedule({weekend, schedule})));
    }
    return weekendSchedulesOf.get(schedule);
};

export const getDoctorFreeWeekends = ({doctorId, schedule}) => {
    const weekendSchedules = getWeekendSchedules({schedule});
    const doctorFreeWeekendSchedules = filter(weekendSchedules, weekendSchedule =>
        isEmpty(getDoctorDuties({doctorId, schedule: weekendSchedule})));
    return doctorFreeWeekendSchedules.length;
};
