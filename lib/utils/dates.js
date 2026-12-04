import {keys, map, once} from "lodash-es";
import {getUnixTime, parse} from 'date-fns';
import {dayKey} from "./day-key.js";
import {desiredDutyDates, desiredFreeDates, notAvailableDates} from "../active-config.js";

const parseFormattedDate = (formattedDate) => getUnixTime(
    parse(formattedDate, 'dd/MM/yyyy', new Date())
);

const getTimestampsFromConfig = config => {
    let result = {};
    for (let key of keys(config)) {
        result[key] = map(config[key], formattedDate => parseFormattedDate(formattedDate));
    }
    return result;
};

const getNotAvailableDateTimestamps = once(() => getTimestampsFromConfig(notAvailableDates));
export const notAvailableDateTimestamps = getNotAvailableDateTimestamps();

const getDesiredDutyDateTimestamps = once(() => getTimestampsFromConfig(desiredDutyDates));
export const desiredDutyDateTimestamps = getDesiredDutyDateTimestamps();

const getDesiredFreeDateTimestamps = once(() => getTimestampsFromConfig(desiredFreeDates));
export const desiredFreeDateTimestamps = getDesiredFreeDateTimestamps();

export const timestampDayIsBetween = ({timestamp, range: {startTimestamp, endTimestamp}}) => {
    const day = dayKey(timestamp);
    return day >= dayKey(startTimestamp) && day <= dayKey(endTimestamp);
};
