import {every, filter} from 'lodash-es';
import {fromUnixTime, getUnixTime, subDays} from 'date-fns';
import {weekdayFromDate, weekdayFromTimestamp} from "../utils/weekdays.js";
import {getOnDutyDoctorId} from "../utils/schedule.js";
import {notConsecutiveWeekdays} from "../active-config.js";

const getLatestRelativeWeekdayTimestamp = ({timestamp, weekday}) => {
    let date = fromUnixTime(timestamp);
    while (weekdayFromDate({date}) !== weekday) {
        date = subDays(date, 1)
    }
    return getUnixTime(date);
};

const canBeAssigned = ({timestamp, doctorId, schedule}) =>
    every(notConsecutiveWeekdays[weekdayFromTimestamp({timestamp})], weekday =>
        getOnDutyDoctorId({
            timestamp: getLatestRelativeWeekdayTimestamp({timestamp, weekday}),
            schedule
        }) !== doctorId);


export const fitness = ({schedule}) =>
    filter(schedule, ({timestamp, doctorId}) =>
        canBeAssigned({timestamp, doctorId, schedule})).length / schedule.length;

// The duties that break the rule (what fitness counts), to point at them on the calendar
export const violations = ({schedule}) =>
    filter(schedule, ({timestamp, doctorId}) => !canBeAssigned({timestamp, doctorId, schedule})).map(({timestamp}) => timestamp);
