import http from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import {fork} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath, URL} from 'node:url';
import {AuthError, createFirebaseAuth, createNoAuth} from './auth.js';
import {getConfigErrorsFor, getConfigWarningsFor, getServerFields} from './config-store.js';
import {serverSettings} from './settings.js';
import {createContact} from './contact.js';
import {createCaptcha} from './captcha.js';
import {createResendMailer} from './mailer.js';
import {createUserConfigStore, createLocalStore} from './user-config-store.js';
import {createFirestoreClientFor, createFirestoreBackend, createFirestoreCreditsBackend, createFirestoreApiKeysBackend, createFirestoreMembersBackend, createFirestoreContactBackend} from './stores/firestore.js';
import {createApiKeys, isApiKey} from './api-keys.js';
import {createMembers} from './members.js';
import {createCredits} from './credits.js';
import {LIMITS, limitErrors} from './limits.js';
import {chargeFor, priceFor, round2, PRICE_CONFIG} from './pricing.js';
import {parseMonth} from './utils/month.js';
import {checkFeasibility} from './feasibility.js';

const MAX_BODY_BYTES = 1024 * 1024;
const WEB_INDEX = new URL('../web/index.html', import.meta.url);
const WEB_STORY = new URL('../web/story.html', import.meta.url);
// The page's own copies of the libraries it uses (built by scripts/build-web.mjs); only these names, nothing else is served from the disk
const VENDOR_FILES = {
    'tailwind.css': 'text/css; charset=utf-8',
    'chart.umd.js': 'text/javascript; charset=utf-8',
    'firebase-app-compat.js': 'text/javascript; charset=utf-8',
    'firebase-auth-compat.js': 'text/javascript; charset=utf-8',
    'firebase-firestore-compat.js': 'text/javascript; charset=utf-8',
    'logo.svg': 'image/svg+xml',
    'hospital.jpg': 'image/jpeg'                // background of the login screen (CC0, see the README)
};
const WORKER_FILE = fileURLToPath(new URL('./schedule-worker.js', import.meta.url));
const JOB_TTL_MS = 30 * 60 * 1000;      // how long a finished job stays readable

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
    error: job.error,
    // What it can cost at most (the reserve) and, once it has ended, what was charged and why (null until then, or without credits)
    price: job.price,
    billing: job.billing ?? null
});

const totalInitialIndividuals = (config) =>
    config.algorithm.populationSize * (config.algorithm.islandOptions?.islands || 1);

// options:
//   auth            who is calling (createFirebaseAuth in production, createNoAuth for local development)
//   store           where each user's configuration lives (see user-config-store.js)
//   allowedOrigins  browsers' origins allowed to call the API; '*' only makes sense without log-in
//   workerFile      the script that calculates one schedule (replaceable in tests)
//   apiKeys         personal API keys (lib/api-keys.js); without it `Bearer od_...` is not understood and /api/keys does not exist
//   credits         each person's credits (lib/credits.js); without it nothing is charged (local development)
//   members         who may use the service (lib/members.js): only registered members, who registered with an invitation; without it
//                   everybody who logs in may (local development)
//   contact         the message form of the author's page (lib/contact.js); without it the page offers the author's email instead
//   payments        false makes the service free whatever `credits` is: nothing is charged and the webapp shows nothing about credits
//   adminUids       who may run several calculations at once and grant credits by hand
//   limits          the caps of lib/limits.js (replaceable in tests)
export const createServer = ({
    auth = createNoAuth(),
    store = createLocalStore(),
    allowedOrigins = ['*'],
    workerFile = WORKER_FILE,
    credits: creditsBackend = null,
    payments = true,
    apiKeys = null,
    members = null,
    contact = null,
    adminUids = [],
    limits = LIMITS
} = {}) => {
    const credits = payments ? creditsBackend : null;
    const isAdmin = (uid) => adminUids.includes(uid);
    const startTimes = new Map();            // uid -> when their calculations started in the last hour
    let starting = 0;                        // calculations being admitted (their credits are being reserved)
    const startingUsers = new Set();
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

    const runningJobs = () => [...jobs.values()].filter(job => job.status === 'running');

    // When a calculation ends the credits are settled: what was calculated is charged and the rest of the reserve goes back; with no
    // result at all (it failed, or was cancelled before the first one) everything goes back.
    const settleJob = async (job) => {
        if (!job.held || job.discard) return;

        try {
            const hasResult = job.result && (job.status === 'completed' || job.status === 'cancelled');
            const generations = hasResult ? job.result.generation : null;
            const settled = hasResult
                ? await credits.settle({
                    uid: job.uid, jobId: job.id, generations,
                    charge: chargeFor({price: job.price, generations, generationLimit: job.generationLimit}),
                    reason: job.timedOut ? 'time-limit' : job.status === 'cancelled' ? 'cancelled' : job.result.stopReason ?? 'generation-limit'
                })
                : await credits.refund({uid: job.uid, jobId: job.id, reason: job.status === 'failed' ? 'failed' : 'cancelled-without-result'});

            if (settled.entry) {
                job.billing = {
                    reserved: job.price,
                    charged: settled.entry.charged,
                    refunded: round2(job.price - settled.entry.charged),
                    reason: settled.entry.reason,
                    generations,
                    generationLimit: job.generationLimit
                };
            }
        } catch (err) {
            // The reserve stays held and recoverStale gives it back later
            console.error(`Could not settle the credits of job ${job.id}:`, err.message);
        }
    };

    const startScheduleJob = ({id = randomUUID(), uid, config, month, monthTimestamp, price = 0, held = false}) => {
        cleanupJobs();

        const job = {
            id,
            uid,
            month,
            price,
            held,
            generationLimit: config.algorithm.generationLimit,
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
        // finish() is called by whichever event ends the job first; the credits are settled once, and then `finished` resolves
        job.finished = new Promise(resolve => {
            job.finish = () => {
                if (job.finishing) return;
                job.finishing = true;
                clearTimeout(job.timer);
                settleJob(job).then(resolve);
            };
        });
        jobs.set(job.id, job);

        // Nothing runs for ever: at the time limit it is stopped and charged for what it did
        job.timer = setTimeout(() => {
            if (job.status !== 'running') return;
            job.timedOut = true;
            job.cancelRequested = true;
            job.worker?.kill();
        }, limits.jobMs);
        job.timer.unref();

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
                        ? (job.timedOut ? 'Stopped at the time limit with best schedule found so far' : 'Stopped with best schedule found so far')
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

    // Decides whether a calculation can start now and, if so, reserves its credits and starts it. The order of the answers:
    // 400 over the caps, 409 the person already has one running, 429 too many this hour or the server is full, 402 no credits.
    const admitJob = async (prepared) => {
        const {uid, config, month} = prepared;
        const refuse = (status, code, error, extra = {}) => ({error: {status, body: {error, code, ...extra}}});

        const problems = limitErrors(config, limits);
        if (problems.length > 0) return refuse(400, 'over-limit', 'This configuration is above the limits', {details: problems});

        const admin = isAdmin(uid);
        if (!admin) {
            if (runningJobs().some(job => job.uid === uid) || startingUsers.has(uid)) {
                return refuse(409, 'already-running', 'You already have a calculation running');
            }
            const hourAgo = Date.now() - 60 * 60 * 1000;
            const recent = (startTimes.get(uid) ?? []).filter(time => time > hourAgo);
            startTimes.set(uid, recent);
            if (recent.length >= limits.jobsPerPersonPerHour) {
                return refuse(429, 'rate-limit', `At most ${limits.jobsPerPersonPerHour} calculations per hour`);
            }
        }
        if (runningJobs().length + starting >= limits.jobsInServerAtOnce) {
            return refuse(429, 'busy', 'The service is busy, try again in a few minutes');
        }

        starting += 1;
        startingUsers.add(uid);
        const id = randomUUID();
        let held = false;
        try {
            const price = credits ? priceFor({config, month, tier: (await getServerFields()).pricingTier}) : 0;

            if (credits && price > 0) {
                const reserve = await credits.hold({uid, jobId: id, amount: price, month, generationLimit: config.algorithm.generationLimit});
                if (!reserve.ok) return refuse(402, 'no-credits', 'Not enough credits', {price, balance: reserve.balance});
                held = true;
            }

            const job = startScheduleJob({...prepared, id, price, held});
            startTimes.set(uid, [...(startTimes.get(uid) ?? []), Date.now()]);
            return {job};
        } catch (err) {
            if (held) await credits.refund({uid, jobId: id, reason: 'failed-to-start'}).catch(() => {});
            throw err;
        } finally {
            starting -= 1;
            startingUsers.delete(uid);
        }
    };

    const handleScheduleRequest = async ({req, url, uid}) => {
        const body = req.method === 'POST' ? await readJsonBody(req) : {};
        const prepared = await prepareJob({uid, month: body.month || url.searchParams.get('month'), allowInfeasible: body.allowInfeasible === true});
        if (prepared.error) return prepared.error;

        const admitted = await admitJob(prepared.job);
        if (admitted.error) return admitted.error;
        const job = admitted.job;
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

        const admitted = await admitJob(prepared.job);
        if (admitted.error) return admitted.error;

        return {status: 202, body: jobPayload(admitted.job)};
    };

    const withServerFields = async (config) => ({...(await getServerFields()), payments, ...config});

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
                // Behind registration the page is marked from the start, so it never paints the app before it knows who is there
                const page = await readFile(WEB_INDEX, 'utf8');
                res.end(members ? page.replace('<html lang="en">', '<html lang="en" data-login-required>') : page);
                return;
            }

            // The author's story, between the coffee button and the donation page: public, it has nobody's data
            if (req.method === 'GET' && (url.pathname === '/story' || url.pathname === '/historia')) {
                res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
                res.end(await readFile(WEB_STORY, 'utf8'));
                return;
            }

            const vendorFile = url.pathname.startsWith('/vendor/') ? url.pathname.slice('/vendor/'.length) : null;
            if (req.method === 'GET' && vendorFile && Object.hasOwn(VENDOR_FILES, vendorFile)) {
                // The files keep their name when they change (a new Tailwind build, a new logo): "no-cache" makes the browser ask every time,
                // and the ETag answers 304 when nothing changed, so nobody keeps an old copy of the styles under a new page.
                const file = await readFile(new URL(`../web/vendor/${vendorFile}`, import.meta.url));
                const etag = `"${createHash('sha1').update(file).digest('hex').slice(0, 20)}"`;
                if (req.headers['if-none-match'] === etag) {
                    res.writeHead(304, {etag, 'cache-control': 'no-cache'});
                    res.end();
                    return;
                }
                res.writeHead(200, {'content-type': VENDOR_FILES[vendorFile], 'cache-control': 'no-cache', etag});
                res.end(file);
                return;
            }

            // What the webapp needs before anybody has logged in: whether it has to show the login and registration screen
            if (req.method === 'GET' && url.pathname === '/api/public-config') {
                sendJson({body: {loginRequired: members !== null, contact: contact !== null, captcha: Boolean(contact?.captcha), version: (await getServerFields()).version, payments}});
                return;
            }

            // Who is asking, for the limits of the public form (the proxy of the host says it)
            const clientAddress = () => String(req.headers['fly-client-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();

            // The image of the captcha of that form: public, with a limit of images per address
            if (contact?.captcha && req.method === 'GET' && url.pathname === '/api/captcha') {
                const puzzle = contact.captcha.issue(clientAddress());
                if (!puzzle) throw Object.assign(new Error('Too many images for now, try again later'), {status: 429, code: 'rate-limit'});
                sendJson({body: puzzle, headers: {'cache-control': 'no-store'}});
                return;
            }

            // The message form of the author's page: public (anybody may write), with its own limits (lib/contact.js)
            if (contact && req.method === 'POST' && url.pathname === '/api/contact') {
                sendJson({body: await contact.send(await readJsonBody(req), {address: clientAddress()})});
                return;
            }

            // Is an invitation good? Public, so the registration page can say so before the person logs in (tokens are 256 random bits)
            if (members && req.method === 'POST' && url.pathname === '/api/invitations/check') {
                const {token} = await readJsonBody(req);
                sendJson({body: await members.check(token)});
                return;
            }

            // Everything below needs a logged-in user
            let uid, viaKey, email;
            try {
                const bearer = String(req.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i)?.[1];
                const caller = apiKeys && isApiKey(bearer) ? await apiKeys.authenticate(req) : await auth.authenticate(req);
                ({uid} = caller);
                email = caller.email ?? null;
                viaKey = caller.via === 'key';
            } catch (err) {
                if (!(err instanceof AuthError)) throw err;
                sendJson({status: 401, body: {error: err.message}, headers: {'www-authenticate': 'Bearer'}});
                return;
            }

            // What an API key must not do: manage keys, erase the account or grant credits (that needs the log-in of the webapp)
            const needsLogin = (path) => viaKey && (path === '/api/keys' || path.startsWith('/api/keys/') || path === '/api/account' || path === '/api/admin/grant'
                || path === '/api/register' || path === '/api/invitations' || path.startsWith('/api/invitations/') || path.startsWith('/api/admin/members'));
            if (needsLogin(url.pathname)) {
                sendJson({status: 403, body: {error: 'This needs you to be signed in on the website; an API key cannot do it', code: 'login-required'}});
                return;
            }

            // Registering: who the person is to the service, and joining with an invitation. Everything else needs to be a member.
            if (members) {
                if (req.method === 'GET' && url.pathname === '/api/me') {
                    sendJson({body: await members.me(uid, {email})});
                    return;
                }
                if (req.method === 'POST' && url.pathname === '/api/register') {
                    const {token} = await readJsonBody(req);
                    sendJson({status: 201, body: await members.redeem(uid, token, {email})});
                    return;
                }
                if (!await members.isMember(uid, {email})) {
                    sendJson({status: 403, body: {error: 'You need an invitation to register', code: 'not-registered'}});
                    return;
                }

                if (url.pathname === '/api/invitations') {
                    if (req.method === 'GET') {
                        sendJson({body: {invitations: await members.listInvitations(uid)}});
                        return;
                    }
                    if (req.method === 'POST') {
                        sendJson({status: 201, body: await members.createInvitation(uid, await readJsonBody(req))});
                        return;
                    }
                }
                const invitationMatch = url.pathname.match(/^\/api\/invitations\/([^/]+)$/);
                if (invitationMatch && req.method === 'DELETE') {
                    const outcome = await members.revokeInvitation(uid, invitationMatch[1]);
                    sendJson(outcome === 'revoked' ? {body: {revoked: true}}
                        : {status: outcome === 'used' ? 409 : 404, body: {error: outcome === 'used' ? 'That invitation has already been used' : 'Invitation not found'}});
                    return;
                }

                // Administrators: who is in, and how many invitations each may create
                if (url.pathname.startsWith('/api/admin/members')) {
                    if (!members.isAdmin(uid)) {
                        sendJson({status: 403, body: {error: 'Only the owner of the service can do this'}});
                        return;
                    }
                    const memberMatch = url.pathname.match(/^\/api\/admin\/members\/([^/]+)$/);
                    if (req.method === 'GET' && url.pathname === '/api/admin/members') {
                        sendJson({body: {members: await members.listMembers()}});
                        return;
                    }
                    if (req.method === 'PUT' && memberMatch) {
                        const {inviteQuota} = await readJsonBody(req);
                        sendJson({body: await members.setQuota(decodeURIComponent(memberMatch[1]), inviteQuota)});
                        return;
                    }
                }
            }

            if (apiKeys && url.pathname === '/api/keys') {
                if (req.method === 'GET') {
                    sendJson({body: {keys: await apiKeys.list(uid)}});
                    return;
                }
                if (req.method === 'POST') {
                    const {label} = await readJsonBody(req);
                    sendJson({status: 201, body: await apiKeys.create(uid, label)});
                    return;
                }
            }

            const keyMatch = apiKeys && url.pathname.match(/^\/api\/keys\/([^/]+)$/);
            if (keyMatch && req.method === 'DELETE') {
                if (!await apiKeys.revoke(uid, keyMatch[1])) {
                    sendJson({status: 404, body: {error: 'Key not found'}});
                    return;
                }
                sendJson({body: {revoked: true}});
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

            // Credits: the balance with the latest movements, what a calculation would cost, and (administrators) grants by hand
            if (req.method === 'GET' && url.pathname === '/api/credits') {
                sendJson({body: credits
                    ? {enabled: true, balance: await credits.balance(uid), ledger: await credits.ledger(uid)}
                    : {enabled: false}});
                return;
            }

            if (req.method === 'GET' && url.pathname === '/api/quote') {
                const month = url.searchParams.get('month');
                parseMonth({month});
                const config = await store.get(uid);
                const {pricingTier, beta} = await getServerFields();
                const price = payments ? priceFor({config, month, tier: pricingTier}) : 0;
                const problems = limitErrors(config, limits);
                const balance = credits ? await credits.balance(uid) : null;
                sendJson({body: {
                    enabled: credits !== null, payments, price, minimum: price > 0 ? PRICE_CONFIG.MIN_CHARGE : 0, beta, balance,
                    affordable: balance === null || balance >= price,
                    allowed: problems.length === 0, problems
                }});
                return;
            }

            if (req.method === 'POST' && url.pathname === '/api/admin/grant') {
                if (!credits || !isAdmin(uid)) {
                    sendJson({status: 403, body: {error: 'Only the owner of the service can grant credits'}});
                    return;
                }
                const {uid: target, amount, note} = await readJsonBody(req);
                if (typeof target !== 'string' || !target || !Number.isFinite(amount) || amount <= 0 || amount > 1000) {
                    sendJson({status: 400, body: {error: 'uid (text) and amount (a number above 0 and up to 1000) are needed'}});
                    return;
                }
                sendJson({body: await credits.grant({uid: target, amount: round2(amount), note: typeof note === 'string' ? note.slice(0, 200) : undefined})});
                return;
            }

            // The person's own data: a copy of it, and its erasure (only where there is a store of per-user data)
            if (url.pathname === '/api/account/export' && req.method === 'GET' && store.exportData) {
                sendJson({
                    body: {exportedAt: new Date().toISOString(), uid, ...await store.exportData(uid), ...(credits ? {credits: await credits.exportData(uid)} : {}), ...(apiKeys ? {apiKeys: await apiKeys.exportData(uid)} : {}), ...(members ? {membership: await members.exportData(uid)} : {})},
                    headers: {'content-disposition': 'attachment; filename="on-duty-data.json"'}
                });
                return;
            }

            if (url.pathname === '/api/account' && req.method === 'DELETE' && store.deleteData) {
                for (const [id, job] of jobs.entries()) {
                    if (job.uid !== uid) continue;
                    job.discard = true;       // its credits are erased with the rest: nothing is settled afterwards
                    job.cancelRequested = true;
                    job.worker?.kill();
                    jobs.delete(id);
                }
                await store.deleteData(uid);
                if (credits) await credits.deleteData(uid);
                if (apiKeys) await apiKeys.deleteData(uid);
                if (members) await members.deleteData(uid);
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
            ].includes(err.message) || err.status === 400;

            const status = err.status >= 400 && err.status < 500 ? err.status : (isClientError ? 400 : 500);
            sendJson({
                status,
                body: {
                    error: err.message,
                    details: err.details,
                    ...(err.status && err.code ? {code: err.code} : {})
                }
            });
        }
    });
};

const isMain = process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href;

if (isMain) {
    const {host, port, projectId, allowedOrigins, adminUids, paymentsEnabled, contact: contactSettings, captchaSecret} = serverSettings(process.env);
    let options = {};

    if (projectId) {
        const client = await createFirestoreClientFor({projectId});
        const credits = createCredits({backend: createFirestoreCreditsBackend({client})});
        const apiKeys = createApiKeys({backend: createFirestoreApiKeysBackend({client})});
        const store = createUserConfigStore({backend: createFirestoreBackend({client})});
        // Whoever was using the service before invitations existed is a member without one: they have saved data, keys or credits
        const hasLegacyData = async (uid) => await store.hasData(uid) || (await apiKeys.list(uid)).length > 0 || await credits.hasAccount(uid);
        options = {
            payments: paymentsEnabled,
            auth: createFirebaseAuth({projectId}),
            apiKeys, store,
            members: createMembers({backend: createFirestoreMembersBackend({client}), adminUids, hasLegacyData}),
            contact: createContact({backend: createFirestoreContactBackend({client}), mailer: contactSettings ? createResendMailer(contactSettings) : null, captcha: createCaptcha(captchaSecret ? {secret: captchaSecret} : {})}),
            allowedOrigins, credits, adminUids
        };
        if (!contactSettings) console.warn('RESEND_API_KEY, CONTACT_FROM and CONTACT_TO are not all set: the messages of the contact form are kept, but not emailed');
        if (adminUids.length === 0) console.warn('ADMIN_UIDS is empty: nobody can create invitations, so nobody new can register');

        // Calculations live in this process's memory: a reserve older than the time limit belongs to one that no longer exists
        const sweep = () => credits.recoverStale({olderThanMs: LIMITS.jobMs + 60_000})
            .then(count => count > 0 && console.log(`Gave back ${count} reserved credits left by calculations that were lost`))
            .catch(err => console.error('Could not give back stale reserves:', err.message));
        if (paymentsEnabled) {
            await sweep();
            setInterval(sweep, 10 * 60 * 1000).unref();
        }
    }

    const server = createServer(options);

    server.listen(port, host, () => {
        console.log(`On-duty API listening on http://${host}:${port} (${projectId ? `log-in required, Firebase project ${projectId}` : 'local mode, no log-in'})`);
    });
}
