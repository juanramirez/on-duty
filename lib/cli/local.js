// The original way of running: the algorithm in this very process, with config/*.js, no server, no credits.
import {validateConfig} from '../validate-config.js';
import {run} from '../runner.js';
import {parseMonth} from '../utils/month.js';

export const runLocal = async ({month}) => {
    const monthTimestamp = parseMonth({month});
    validateConfig({monthTimestamp});
    await run({monthTimestamp});
};
