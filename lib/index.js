#!/usr/bin/env node
import minimist from 'minimist';
import {COMMANDS, runCli} from './cli/commands.js';

const argv = process.argv.slice(2);
const args = minimist(argv);
const [command] = args._;

// `on-duty --month 2026-12` (no command) is what `yarn start --month` has always done: calculate here, with config/*.js
if (!command && (args.month || args.m) && !args.help) {
    const {runLocal} = await import('./cli/local.js');
    try {
        await runLocal({month: String(args.month || args.m)});
    } catch (err) {
        console.error(err.message.includes('YYYY-MM') ? 'Usage: on-duty --month YYYY-MM  (e.g. --month 2024-03)' : err.message);
        process.exit(1);
    }
} else if (!command || COMMANDS.includes(String(command))) {
    process.exitCode = await runCli({argv});
} else {
    process.exitCode = await runCli({argv: ['help']});
    console.error(`Unknown command "${command}".`);
    process.exitCode = 1;
}
