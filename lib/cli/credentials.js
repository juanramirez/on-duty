// Where the command line keeps the address of the service and the API key: ~/.config/on-duty/credentials.json (only the owner can read it).
// ON_DUTY_URL and ON_DUTY_API_KEY take precedence over the file, e.g. for CI. ON_DUTY_CONFIG_DIR moves the folder.
import {chmod, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';

export const credentialsDir = (env = process.env) =>
    env.ON_DUTY_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'on-duty');

const credentialsFile = (env) => join(credentialsDir(env), 'credentials.json');

const readSaved = async (env) => {
    try {
        const saved = JSON.parse(await readFile(credentialsFile(env), 'utf8'));
        return {url: typeof saved.url === 'string' ? saved.url : null, key: typeof saved.key === 'string' ? saved.key : null};
    } catch {
        return {url: null, key: null};
    }
};

export const loadCredentials = async (env = process.env) => {
    const saved = await readSaved(env);
    return {url: env.ON_DUTY_URL || saved.url, key: env.ON_DUTY_API_KEY || saved.key};
};

export const saveCredentials = async ({url, key}, env = process.env) => {
    await mkdir(credentialsDir(env), {recursive: true, mode: 0o700});
    await writeFile(credentialsFile(env), JSON.stringify({url, key}, null, 2) + '\n', {mode: 0o600});
    await chmod(credentialsFile(env), 0o600);      // writeFile keeps the mode of a file that already existed
};

// true if there was something to forget
export const clearCredentials = async (env = process.env) => {
    const had = (await readSaved(env)).key !== null;
    await rm(credentialsFile(env), {force: true});
    return had;
};
