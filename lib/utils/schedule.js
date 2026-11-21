import {filter, find, map, min} from 'lodash-es';
import {format, fromUnixTime} from 'date-fns';
import {dayKey} from './day-key.js';
import {getDoctor} from "./doctors.js";

export const getScheduleFirstTimestamp = ({schedule}) =>
    min(map(schedule, ({timestamp}) => timestamp));

export const getOnDutyDoctorId = ({timestamp: wantedTimestamp, schedule}) => {
    const wantedDay = dayKey(wantedTimestamp);
    const found = find(schedule, ({timestamp}) => dayKey(timestamp) === wantedDay);
    return found ? found.doctorId : null;
};

export const getDoctorDuties = ({doctorId: wantedDoctorId, schedule}) =>
    map(
        filter(schedule, ({doctorId}) => doctorId === wantedDoctorId),
        ({timestamp}) => timestamp
    );

export const scheduleReport = ({schedule}) =>
    schedule.map(({timestamp, doctorId}) =>
        format(fromUnixTime(timestamp), 'EEE dd/MM/yyyy') + ', doctor: ' + getDoctor({doctorId}).name).join('\n');
