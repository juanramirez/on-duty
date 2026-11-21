// A worker that reports progress at a pace the tests control, then waits to be stopped (the real one needs minutes to calculate)
// Safety net: never outlive a test that failed before stopping the job
setTimeout(() => process.exit(0), 60000);

const send = (progress) => process.send({type: 'progress', progress});

process.on('message', async (message) => {
    if (message?.type !== 'start') return;
    send({phase: 'initializing', current: 5, total: 10, percent: 12});
    await new Promise(resolve => setTimeout(resolve, 1200));
    // 10% of the first evaluation after 1.2 s: a generation takes about 12 s, and there are 50 of them
    send({phase: 'evolving', current: 0, total: 50, percent: 25, evalCurrent: 300, evalTotal: 3000});
});
