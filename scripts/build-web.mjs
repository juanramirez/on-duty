// Builds web/vendor: the CSS the page uses (Tailwind, only the classes it contains) and the libraries it used to load from CDNs.
// The page serves them itself, so a visit does not tell third parties who is using the service. Run `npm run build:web` after
// changing the markup of web/index.html or the version of a library; the result is committed.
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const vendor = `${root}web/vendor`;
mkdirSync(vendor, {recursive: true});

execFileSync(process.execPath, [`${root}node_modules/tailwindcss/lib/cli.js`, '-c', `${root}tailwind.config.cjs`, '-i', `${root}web/tailwind.input.css`, '-o', `${vendor}/tailwind.css`, '--minify'], {stdio: 'inherit', cwd: root});

const libraries = {
    'chart.umd.js': 'node_modules/chart.js/dist/chart.umd.js',
    'firebase-app-compat.js': 'node_modules/firebase/firebase-app-compat.js',
    'firebase-auth-compat.js': 'node_modules/firebase/firebase-auth-compat.js',
    'firebase-firestore-compat.js': 'node_modules/firebase/firebase-firestore-compat.js'
};
for (const [name, from] of Object.entries(libraries)) copyFileSync(`${root}${from}`, `${vendor}/${name}`);
