// A worker that reports progress at a pace the tests control, then waits to be stopped (the real one needs minutes to calculate)
// Safety net: never outlive a test that failed before stopping the job
setTimeout(() => process.exit(0), 60000);

const send = (progress, best) => process.send({type: 'progress', progress, ...(best ? {best} : {})});

process.on('message', async (message) => {
    if (message?.type !== 'start') return;
    send({phase: 'initializing', current: 5, total: 10, percent: 12});
    await new Promise(resolve => setTimeout(resolve, 1200));
    // 10% of the first evaluation after 1.2 s: a generation takes about 12 s, and there are 50 of them
    send({phase: 'evolving', current: 0, total: 50, percent: 25, evalCurrent: 300, evalTotal: 3000},
        {score: 99.0285, mean: 93.3, generation: 0, hardConstraintsMet: true, quality: 0.838, schedule: [], report: ''});
});
