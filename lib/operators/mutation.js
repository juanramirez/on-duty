import {map} from 'lodash-es';
import {doctorIds} from "../utils/doctors.js";

const getDifferentDoctorId = ({doctorId, randomGenerator}) => {
    if (doctorIds.length < 2) return doctorId;   // nobody else to choose (looking for a different one would never end)
    let result = null;
    do {
        result = doctorIds[Math.floor(randomGenerator.random() * doctorIds.length)]
    } while (result === doctorId);
    return result;
};

export const mutate = ({schedule, mutationProbability, mutationAggresivity, randomGenerator}) => {
    if (randomGenerator.random() < mutationProbability) {
        return map(schedule, ({timestamp, doctorId}) =>
            ({timestamp, doctorId: randomGenerator.random() < mutationAggresivity
                    ? getDifferentDoctorId({doctorId, randomGenerator})
                    : doctorId})
        )
    } else {
        return schedule;
    }
};
