// The command line as a client of the REST API: on-duty login | logout | credits | quote | generate | config
// Everything the commands need from the outside is passed in (streams, environment, fetch, clock), so it is testable.
import {readFile, writeFile} from 'node:fs/promises';
import minimist from 'minimist';
import {ApiError, createClient, normalizeUrl} from './client.js';
import {clearCredentials, loadCredentials, saveCredentials} from './credentials.js';

export const COMMANDS = ['login', 'logout', 'credits', 'quote', 'generate', 'config', 'help'];

const HELP = `on-duty: schedule hospital on-duty days with an evolutionary algorithm

Usage:
  on-duty login [--url <address>] [--key <key>]   Save the address of the service and your API key
  on-duty logout                                   Forget them
  on-duty credits                                  Your balance and latest movements
  on-duty quote --month YYYY-MM                    What a calculation would cost
  on-duty generate --month YYYY-MM [options]       Calculate the schedule on the service
      --out <file>          write the result to a file (the report, or the JSON with --json)
      --json                the whole result as JSON instead of the text report
      --allow-infeasible    calculate even if the hard constraints can never be met
      --local               calculate on this machine with config/*.js (no service, no credits)
  on-duty config get [--out <file>]                Your configuration (doctors, dates, weights) as JSON
  on-duty config put <file>                        Replace your configuration with a JSON file

Without a command, \`--month YYYY-MM\` calculates locally, as before.

Create the API key on the website (signed in): it is shown once. Keys are kept in ~/.config/on-duty/credentials.json;
ON_DUTY_URL and ON_DUTY_API_KEY override it. Managing keys, erasing the account and buying credits are done on the website.
`;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const POLL_MS = 1000;
const fail = (message) => { throw new ApiError(message); };
const month = (args) => MONTH.test(String(args.month ?? args.m ?? '')) ? String(args.month ?? args.m) : fail('Usage: --month YYYY-MM  (e.g. --month 2026-12)');
const credits = (n) => Number.isInteger(n) ? String(n) : n.toFixed(2);

// One line of text typed by the person; on a terminal the characters are read one by one so they are not echoed (it is a secret)
const readLine = async ({stdin, stderr, prompt}) => {
    stderr.write(prompt);

    if (stdin.isTTY && stdin.setRawMode) {
        return new Promise(resolve => {
            let line = '';
            const done = () => { stdin.setRawMode(false); stdin.off('data', onData); stdin.pause(); stderr.write('\n'); };
            const onData = (chunk) => {
                for (const char of chunk.toString('utf8')) {
                    if (char === '\r' || char === '\n' || char === '\u0004') { done(); return resolve(line.trim()); }
                    if (char === '\u0003') { done(); process.exit(130); }
                    line = char === '\u007f' ? line.slice(0, -1) : line + char;
                }
            };
            stdin.setRawMode(true);
            stdin.resume();
            stdin.on('data', onData);
        });
    }

    const {createInterface} = await import('node:readline');
    const rl = createInterface({input: stdin, terminal: false});
    return new Promise(resolve => {
        rl.once('line', line => { resolve(line.trim()); rl.close(); });      // close() emits 'close' at once: resolve first
        rl.once('close', () => resolve(''));
    });
};

export const runCli = async ({argv, env = process.env, stdout = process.stdout, stderr = process.stderr, stdin = process.stdin, fetchImpl = fetch, sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)), signals = process}) => {
    const args = minimist(argv, {boolean: ['json', 'local', 'allow-infeasible', 'help'], string: ['url', 'key', 'out', 'month', 'm']});
    const [command = 'help', ...rest] = args._.map(String);
    const print = (text) => stdout.write(text.endsWith('\n') ? text : text + '\n');
    const info = (text) => stderr.write(text + '\n');

    // The client of the saved service, or why there is none
    const connect = async () => {
        const {url, key} = await loadCredentials(env);
        if (!url || !key) fail('Not signed in: run `on-duty login` first (or set ON_DUTY_URL and ON_DUTY_API_KEY).');
        return createClient({url, key, fetchImpl});
    };

    try {
        if (args.help || command === 'help') { print(HELP); return 0; }

        if (command === 'login') {
            const saved = await loadCredentials(env);
            const url = normalizeUrl(args.url || env.ON_DUTY_URL || saved.url || fail('Where is the service? Use --url https://...'));
            const key = args.key || env.ON_DUTY_API_KEY || await readLine({stdin, stderr, prompt: `API key for ${url} (create it on the website): `});
            if (!key.startsWith('od_')) fail('That does not look like an on-duty API key (they start with "od_").');

            // Checked before it is saved
            const {balance, enabled} = await createClient({url, key, fetchImpl}).credits();
            await saveCredentials({url, key}, env);
            info(`Signed in to ${url}${enabled ? `, balance: ${credits(balance)} credits` : ''}.`);
            return 0;
        }

        if (command === 'logout') {
            info(await clearCredentials(env) ? 'Signed out: the saved key was deleted from this machine. Revoke it on the website too if you will not use it again.' : 'There was no saved key.');
            return 0;
        }

        if (command === 'credits') {
            const result = await (await connect()).credits();
            if (!result.enabled) { print('This service does not charge credits.'); return 0; }
            print(`Balance: ${credits(result.balance)} credits`);
            for (const entry of result.ledger.slice(0, 10)) print(`  ${entry.createdAt?.slice(0, 16).replace('T', ' ')}  ${entry.type ?? ''} ${entry.note ?? entry.reason ?? ''}`.trimEnd());
            return 0;
        }

        if (command === 'quote') {
            const quote = await (await connect()).quote(month(args));
            if (!quote.allowed) { info(`Not allowed: ${quote.problems.join(' ')}`); return 1; }
            print(quote.enabled
                ? `Up to ${credits(quote.price)} credits (minimum charge ${credits(quote.minimum)}); you have ${credits(quote.balance)}${quote.affordable ? '' : ' (not enough)'}.`
                : 'Free: this service does not charge credits.');
            return quote.affordable ? 0 : 1;
        }

        if (command === 'config') {
            const [action, file] = rest;
            const client = await connect();
            if (action === 'get') {
                const text = JSON.stringify(await client.getConfig(), null, 2) + '\n';
                if (args.out) { await writeFile(args.out, text); info(`Written to ${args.out}`); } else print(text);
                return 0;
            }
            if (action === 'put' && file) {
                let config;
                try { config = JSON.parse(await readFile(file, 'utf8')); } catch (err) { fail(`Could not read ${file} as JSON: ${err.message}`); }
                const saved = await client.putConfig(config);
                info(`Configuration saved (${saved.doctors.length} doctors).`);
                for (const warning of saved.warnings ?? []) info(`Warning: ${warning}`);
                return 0;
            }
            fail('Usage: on-duty config get [--out file]  |  on-duty config put <file>');
        }

        if (command === 'generate') return await generate();

        fail(`Unknown command "${command}". Run \`on-duty help\`.`);
    } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        info(`Error: ${err.message}`);
        return 1;
    }

    async function generate() {
        const target = month(args);
        if (args.local) {
            const {runLocal} = await import('./local.js');
            await runLocal({month: target});
            return 0;
        }

        const client = await connect();
        let job = await client.startJob({month: target, allowInfeasible: args['allow-infeasible']});
        info(`Calculating ${target}... (Ctrl+C stops it and keeps the best schedule found so far)`);

        // First Ctrl+C: stop it on the server, which answers with the best schedule so far. Second one: leave right away.
        let stopping = false;
        const onSigint = () => {
            if (stopping) { info('\nLeaving; the calculation is stopped on the server by its time limit.'); process.exit(130); }
            stopping = true;
            client.cancelJob(job.id).catch(() => {});
        };
        signals.on('SIGINT', onSigint);

        try {
            while (job.status === 'running') {
                if (stderr.isTTY) {
                    const {percent = 0, bestScore} = job.progress ?? {};
                    stderr.write(`\x1b[2K\r${stopping ? 'Stopping' : job.progress?.phase ?? 'working'} ${percent}%${bestScore !== undefined ? ` | best: ${bestScore.toFixed(2)}` : ''}`);
                }
                await sleep(POLL_MS);
                job = await client.getJob(job.id);
            }
        } finally {
            signals.off('SIGINT', onSigint);
            if (stderr.isTTY) stderr.write('\x1b[2K\r');
        }

        if (job.status === 'failed') fail(job.error || 'The schedule could not be calculated');
        if (!job.result) fail('Stopped before any schedule was evaluated; nothing was charged.');

        const text = args.json ? JSON.stringify(job.result, null, 2) + '\n' : job.result.report;
        if (args.out) { await writeFile(args.out, text.endsWith('\n') ? text : text + '\n'); info(`Written to ${args.out}`); } else print(text);

        if (job.billing) info(`Charged ${credits(job.billing.charged)} credits (reserved ${credits(job.billing.reserved)}, given back ${credits(job.billing.refunded)}).`);
        if (job.status === 'cancelled') info('Stopped early: this is the best schedule found so far.');
        else if (job.result.hardConstraintsMet === false) info('Warning: this schedule does not meet every hard constraint.');
        return 0;
    }
};
