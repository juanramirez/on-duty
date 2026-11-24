import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {fork} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath, URL} from 'node:url';
import {AuthError, createFirebaseAuth, createNoAuth} from './auth.js';
import {getConfigErrorsFor, getConfigWarningsFor, getServerFields} from './config-store.js';
import {serverSettings} from './settings.js';
import {createUserConfigStore, createLocalStore} from './user-config-store.js';
import {createFirestoreBackendFor} from './stores/firestore.js';
import {parseMonth} from './utils/month.js';
import {checkFeasibility} from './feasibility.js';

const MAX_BODY_BYTES = 1024 * 1024;
const WEB_INDEX = new URL('../web/index.html', import.meta.url);
// The page's own copies of the libraries it uses (built by scripts/build-web.mjs); only these names, nothing else is served from the disk
const VENDOR_FILES = {
    'tailwind.css': 'text/css; charset=utf-8',
    'chart.umd.js': 'text/javascript; charset=utf-8',
    'firebase-app-compat.js': 'text/javascript; charset=utf-8',
    'firebase-auth-compat.js': 'text/javascript; charset=utf-8',
    'firebase-firestore-compat.js': 'text/javascript; charset=utf-8'
};
const WORKER_FILE = fileURLToPath(new URL('./schedule-worker.js', import.meta.url));
const JOB_TTL_MS = 30 * 60 * 1000;

const readJsonBody = (req) =>
    new Promise((resolve, reject) => {
        let body = '';

        req.on('data', chunk => {
            body += chunk;
            if (body.length > MAX_BODY_BYTES) {
                reject(new Error('Request body is too large'));
                req.destroy();
            }
        });

        req.on('end', () => {
            if (!body) {
                resolve({});
                return;
            }

            try {
                resolve(JSON.parse(body));
            } catch (err) {
                reject(new Error('Request body must be valid JSON'));
            }
        });

        req.on('error', reject);
    });

const jobPayload = (job) => ({
    id: job.id,
    month: job.month,
    status: job.status,
    progress: job.progress,
    result: job.result,
    latestResult: job.latestResult ?? null,
    error: job.error
});

const totalInitialIndividuals = (config) =>
    config.algorithm.populationSize * (config.algorithm.islandOptions?.islands || 1);

// options:
//   auth            who is calling (createFirebaseAuth in production, createNoAuth for local development)
//   store           where each user's configuration lives (see user-config-store.js)
//   allowedOrigins  browsers' origins allowed to call the API; '*' only makes sense without log-in
//   workerFile      the script that calculates one schedule (replaceable in tests)
export const createServer = ({
    auth = createNoAuth(),
    store = createLocalStore(),
    allowedOrigins = ['*'],
    workerFile = WORKER_FILE
} = {}) => {
    // Jobs belong to the user who started them: nobody else can read, follow or cancel them.
    const jobs = new Map();

    const cleanupJobs = () => {
        const now = Date.now();

        for (const [id, job] of jobs.entries()) {
            if (job.status !== 'running' && now - job.updatedAt > JOB_TTL_MS) {
                jobs.delete(id);
            }
        }
    };

    const ownJob = (uid, id) => {
        const job = jobs.get(id);
        return job && job.uid === uid ? job : null;
    };

    const startScheduleJob = ({uid, config, month, monthTimestamp}) => {
        cleanupJobs();

        const job = {
            id: randomUUID(),
            uid,
            month,
            status: 'running',
            cancelRequested: false,
            progress: {
                phase: 'initializing',
                current: 0,
                total: totalInitialIndividuals(config),
                percent: 0,
                message: 'Creating initial population'
            },
            result: null,
            error: null,
            latestResult: null,
            worker: null,
            updatedAt: Date.now()
        };
        job.finished = new Promise(resolve => { job.finish = resolve; });
        jobs.set(job.id, job);

        // One process per job, running with this user's configuration
        const worker = fork(workerFile, [], {
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
            env: {...process.env, ONDUTY_CONFIG_JSON: JSON.stringify(config)}
        });
        job.worker = worker;

        worker.on('message', message => {
            if (message.type === 'progress') {
                job.progress = message.progress;
                if (message.best) {
                    job.latestResult = {month, ...message.best};
                }
                job.updatedAt = Date.now();
                return;
            }

            if (message.type === 'completed') {
                job.status = 'completed';
                job.progress = {
                    ...job.progress,
                    phase: 'completed',
                    percent: 100,
                    message: 'Completed'
                };
                job.result = {month, ...message.result};
                job.updatedAt = Date.now();
                job.finish();
                return;
            }

            if (message.type === 'failed') {
                job.status = 'failed';
                job.error = message.error;
                job.progress = {
                    ...job.progress,
                    phase: 'failed',
                    message: message.error
                };
                job.updatedAt = Date.now();
                job.finish();
            }
        });

        worker.on('exit', () => {
            job.worker = null;

            if (job.status === 'running' && job.cancelRequested) {
                job.status = 'cancelled';
                job.progress = {
                    ...job.progress,
                    phase: 'cancelled',
                    percent: job.latestResult ? 100 : job.progress.percent,
                    message: job.latestResult
                        ? 'Stopped with best schedule found so far'
                        : 'Stopped before a schedule was evaluated'
                };
                if (job.latestResult) {
                    job.result = job.latestResult;
                }
                job.updatedAt = Date.now();
            } else if (job.status === 'running') {
                job.status = 'failed';
                job.error = 'Schedule worker stopped unexpectedly';
                job.progress = {
                    ...job.progress,
                    phase: 'failed',
                    message: job.error
                };
                job.updatedAt = Date.now();
            }
            job.finish();
        });

        worker.send({type: 'start', monthTimestamp});

        return job;
    };

    // Reads the requested month and the user's configuration; answers 400 with the reasons if the configuration cannot be used,
    // and 422 (code 'infeasible', with where it fails) if the hard constraints can never be met, unless the person asked to go ahead anyway.
    const prepareJob = async ({uid, month, allowInfeasible = false}) => {
        const monthTimestamp = parseMonth({month});
        const config = await store.get(uid);
        const configErrors = getConfigErrorsFor(config);

        if (configErrors.length > 0) {
            return {
                error: {
                    status: 400,
                    body: {error: 'Invalid configuration for requested month', details: configErrors}
                }
            };
        }

        if (!allowInfeasible) {
            const feasibility = checkFeasibility({config, monthTimestamp});

            if (feasibility.feasible === false) {
                return {
                    error: {
                        status: 422,
                        body: {error: 'The hard constraints cannot be met for this month', code: 'infeasible', feasibility}
                    }
                };
            }
        }

        return {job: {uid, config, month, monthTimestamp}};
    };

    const handleScheduleRequest = async ({req, url, uid}) => {
        const body = req.method === 'POST' ? await readJsonBody(req) : {};
        const prepared = await prepareJob({uid, month: body.month || url.searchParams.get('month'), allowInfeasible: body.allowInfeasible === true});
        if (prepared.error) return prepared.error;

        const job = startScheduleJob(prepared.job);
        await job.finished;

        if (job.status !== 'completed') {
            return {status: 500, body: {error: job.error || 'The schedule could not be calculated'}};
        }

        return {status: 200, body: job.result};
    };

    const handleStartScheduleJob = async ({req, uid}) => {
        const body = await readJsonBody(req);
        const prepared = await prepareJob({uid, month: body.month, allowInfeasible: body.allowInfeasible === true});
        if (prepared.error) return prepared.error;

        return {status: 202, body: jobPayload(startScheduleJob(prepared.job))};
    };

    const withServerFields = async (config) => ({...(await getServerFields()), ...config});

    const corsHeaders = (req) => {
        const origin = req.headers.origin;
        const headers = {
            'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
            'access-control-allow-headers': 'content-type,authorization',
            vary: 'Origin'
        };

        if (allowedOrigins.includes('*')) headers['access-control-allow-origin'] = '*';
        else if (origin && allowedOrigins.includes(origin)) headers['access-control-allow-origin'] = origin;

        return headers;
    };

    return http.createServer(async (req, res) => {
        const sendJson = ({status = 200, body, headers = {}}) => {
            res.writeHead(status, {'content-type': 'application/json; charset=utf-8', ...corsHeaders(req), ...headers});
            res.end(JSON.stringify(body, null, 2));
        };

        if (req.method === 'OPTIONS') {
            res.writeHead(204, corsHeaders(req));
            res.end();
            return;
        }

        const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

        try {
            if (req.method === 'GET' && url.pathname === '/health') {
                sendJson({body: {status: 'ok'}});
                return;
            }

            if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/web')) {
                res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
                res.end(await readFile(WEB_INDEX, 'utf8'));
                return;
            }

            const vendorFile = url.pathname.startsWith('/vendor/') ? url.pathname.slice('/vendor/'.length) : null;
            if (req.method === 'GET' && vendorFile && Object.hasOwn(VENDOR_FILES, vendorFile)) {
                res.writeHead(200, {'content-type': VENDOR_FILES[vendorFile], 'cache-control': 'public, max-age=3600'});
                res.end(await readFile(new URL(`../web/vendor/${vendorFile}`, import.meta.url)));
                return;
            }

            // Everything below needs a logged-in user
            let uid;
            try {
                ({uid} = await auth.authenticate(req));
            } catch (err) {
                if (!(err instanceof AuthError)) throw err;
                sendJson({status: 401, body: {error: err.message}, headers: {'www-authenticate': 'Bearer'}});
                return;
            }

            if (req.method === 'GET' && url.pathname === '/api/doctors') {
                sendJson({body: {doctors: (await store.get(uid)).doctors}});
                return;
            }

            if (req.method === 'GET' && url.pathname === '/api/config') {
                sendJson({body: await withServerFields(await store.get(uid))});
                return;
            }

            if (req.method === 'PUT' && url.pathname === '/api/config') {
                const config = await readJsonBody(req);
                const saved = await store.save(uid, config);
                sendJson({body: {...await withServerFields(saved), warnings: getConfigWarningsFor(saved)}});
                return;
            }

            if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/api/schedules') {
                sendJson(await handleScheduleRequest({req, url, uid}));
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/schedule-jobs') {
                sendJson(await handleStartScheduleJob({req, uid}));
                return;
            }

            // The person's own data: a copy of it, and its erasure (only where there is a store of per-user data)
            if (url.pathname === '/api/account/export' && req.method === 'GET' && store.exportData) {
                sendJson({
                    body: {exportedAt: new Date().toISOString(), uid, ...await store.exportData(uid)},
                    headers: {'content-disposition': 'attachment; filename="on-duty-data.json"'}
                });
                return;
            }

            if (url.pathname === '/api/account' && req.method === 'DELETE' && store.deleteData) {
                for (const [id, job] of jobs.entries()) {
                    if (job.uid !== uid) continue;
                    job.cancelRequested = true;
                    job.worker?.kill();
                    jobs.delete(id);
                }
                await store.deleteData(uid);
                sendJson({body: {deleted: true}});
                return;
            }

            const cancelJobMatch = url.pathname.match(/^\/api\/schedule-jobs\/([^/]+)\/cancel$/);
            if (req.method === 'POST' && cancelJobMatch) {
                const job = ownJob(uid, cancelJobMatch[1]);
                if (!job) {
                    sendJson({status: 404, body: {error: 'Job not found'}});
                    return;
                }

                if (job.status === 'running') {
                    job.cancelRequested = true;
                    job.progress = {
                        ...job.progress,
                        message: 'Stopping now'
                    };
                    job.worker?.kill();
                    job.updatedAt = Date.now();
                }

                sendJson({body: jobPayload(job)});
                return;
            }

            const jobMatch = url.pathname.match(/^\/api\/schedule-jobs\/([^/]+)$/);
            if (req.method === 'GET' && jobMatch) {
                cleanupJobs();
                const job = ownJob(uid, jobMatch[1]);
                if (!job) {
                    sendJson({status: 404, body: {error: 'Job not found'}});
                    return;
                }

                sendJson({body: jobPayload(job)});
                return;
            }

            sendJson({status: 404, body: {error: 'Not found'}});
        } catch (err) {
            const isClientError = [
                'Month must use YYYY-MM format',
                'Request body is too large',
                'Request body must be valid JSON',
                'Invalid configuration'
            ].includes(err.message);

            sendJson({
                status: isClientError ? 400 : 500,
                body: {
                    error: err.message,
                    details: err.details
                }
            });
        }
    });
};

const isMain = process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href;

if (isMain) {
    const {host, port, projectId, allowedOrigins} = serverSettings(process.env);
    const server = projectId
        ? createServer({
            auth: createFirebaseAuth({projectId}),
            store: createUserConfigStore({backend: await createFirestoreBackendFor({projectId})}),
            allowedOrigins
        })
        : createServer();

    server.listen(port, host, () => {
        console.log(`On-duty API listening on http://${host}:${port} (${projectId ? `log-in required, Firebase project ${projectId}` : 'local mode, no log-in'})`);
    });
}
