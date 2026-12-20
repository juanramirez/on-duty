// The calendar day (in local time, as date-fns reads it) of a Unix timestamp as a sortable number, e.g. 20261201.
// Cheap on purpose: the fitness functions compare days thousands of times per generation, and going through date-fns objects
// (fromUnixTime, startOfDay, isSameDay...) was most of the time of a calculation.
export const dayKey = timestamp => {
    const date = new Date(timestamp * 1000);
    return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
};
