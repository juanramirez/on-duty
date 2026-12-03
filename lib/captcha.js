import {createHmac, randomBytes, randomInt, timingSafeEqual} from 'node:crypto';

// A captcha of text in an image, with no third party and no keys: five characters, drawn warped, turned and crossed by lines, which the person
// types. The server does not keep the answer: the token that goes with the image has the HMAC of (id, expiry, answer) with a secret that only the
// server has, so nobody can work out the answer from the token (not even trying all of them: that is not possible without the secret) and the
// check is "is the HMAC of what they typed the one in the token". What makes it safe: each image can be tried once (a wrong answer spends it,
// so no guessing over the same image), it expires, and the images are given at a limited rate per address.
//
// The characters are drawn as strokes, not as text in the SVG: nothing in the image says the answer to a program that reads the file.

const CHARS = '2345679ACEFHJKMNPRTUWXY';      // without the ones that look like others (0 O, 1 I L, 5 S, 2 Z, 8 B)
const LENGTH = 5;

// Each character: lines (a list of points) on a grid of 4 wide by 6 high
const GLYPHS = {
    2: [[[0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [0, 6], [4, 6]]],
    3: [[[0, 0], [4, 0], [2, 2.6], [3, 3], [4, 4], [4, 5], [3, 6], [1, 6], [0, 5]]],
    4: [[[3, 6], [3, 0], [0, 4], [4, 4]]],
    5: [[[4, 0], [0, 0], [0, 3], [3, 3], [4, 4], [4, 5], [3, 6], [1, 6], [0, 5]]],
    6: [[[4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]]],
    7: [[[0, 0], [4, 0], [1, 6]]],
    9: [[[4, 3], [1, 3], [0, 2], [0, 1], [1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6], [0, 5]]],
    A: [[[0, 6], [2, 0], [4, 6]], [[1, 4], [3, 4]]],
    C: [[[4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5]]],
    E: [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
    F: [[[4, 0], [0, 0], [0, 6]], [[0, 3], [3, 3]]],
    H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
    J: [[[4, 0], [4, 5], [3, 6], [1, 6], [0, 5]]],
    K: [[[0, 0], [0, 6]], [[4, 0], [0, 3], [4, 6]]],
    M: [[[0, 6], [0, 0], [2, 3], [4, 0], [4, 6]]],
    N: [[[0, 6], [0, 0], [4, 6], [4, 0]]],
    P: [[[0, 6], [0, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]]],
    R: [[[0, 6], [0, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]], [[2, 3], [4, 6]]],
    T: [[[0, 0], [4, 0]], [[2, 0], [2, 6]]],
    U: [[[0, 0], [0, 5], [1, 6], [3, 6], [4, 5], [4, 0]]],
    W: [[[0, 0], [1, 6], [2, 3], [3, 6], [4, 0]]],
    X: [[[0, 0], [4, 6]], [[4, 0], [0, 6]]],
    Y: [[[0, 0], [2, 3], [4, 0]], [[2, 3], [2, 6]]]
};
const COLOURS = ['#1f2933', '#7a1f1f', '#1b4d8c', '#2d6a3e', '#6b3fa0', '#8a5a00'];

const WIDTH = 230;
const HEIGHT = 80;
const between = (low, high) => low + Math.random() * (high - low);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const fixed = (number) => number.toFixed(1);

const curve = (width, colour) => {         // a line that crosses the image from one side to the other, in waves
    const y = () => between(8, HEIGHT - 8);
    return `<path d="M0 ${fixed(y())} C${fixed(between(50, 90))} ${fixed(y())} ${fixed(between(120, 170))} ${fixed(y())} ${WIDTH} ${fixed(y())}" fill="none" stroke="${colour}" stroke-width="${fixed(width)}" opacity=".75"/>`;
};

// The image with the characters of `text`, as the text of an SVG
export const renderSvg = (text) => {
    const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}">`, `<rect width="${WIDTH}" height="${HEIGHT}" rx="8" fill="#f1f3f6"/>`];
    for (let i = 0; i < 5; i++) parts.push(curve(between(1.2, 2.4), pick(COLOURS)));

    Array.from(text).forEach((char, i) => {
        const scale = between(5.2, 6.6);
        const angle = between(-24, 24) * Math.PI / 180;
        const [cx, cy] = [24 + i * 40 + between(-4, 4), HEIGHT / 2 + between(-5, 5)];
        const [waves, phase] = [between(1.5, 3), between(0, 6.28)];
        const place = ([x, y]) => {
            let px = (x - 2 + between(-0.18, 0.18)) * scale;
            const py = (y - 3 + between(-0.18, 0.18)) * scale;
            px += waves * Math.sin(py * 0.32 + phase);                       // the warp
            return [cx + px * Math.cos(angle) - py * Math.sin(angle), cy + px * Math.sin(angle) + py * Math.cos(angle)];
        };
        const d = GLYPHS[char].map(line => line.map((point, k) => (k ? 'L' : 'M') + place(point).map(fixed).join(' ')).join('')).join('');
        parts.push(`<path d="${d}" fill="none" stroke="${pick(COLOURS)}" stroke-width="${fixed(between(3, 4.2))}" stroke-linecap="round" stroke-linejoin="round"/>`);
    });

    for (let i = 0; i < 3; i++) parts.push(curve(between(1.4, 2.2), pick(COLOURS)));
    for (let i = 0; i < 30; i++) parts.push(`<circle cx="${fixed(between(0, WIDTH))}" cy="${fixed(between(0, HEIGHT))}" r="${fixed(between(0.8, 1.8))}" fill="${pick(COLOURS)}" opacity=".6"/>`);
    return parts.join('') + '</svg>';
};

const randomText = () => Array.from({length: LENGTH}, () => CHARS[randomInt(CHARS.length)]).join('');
const normalize = (text) => String(text).toUpperCase().replace(/[^A-Z0-9]/g, '');
const mac = (secret, id, expires, answer) => createHmac('sha256', secret).update(`${id}.${expires}.${answer}`).digest('hex');

// options: secret (a random one when the server starts), ttlMs (how long an image can be answered), perMinute (images that an address may ask
// for), now (the clock), generate (the text of an image: random; tests give their own)
export const createCaptcha = ({secret = randomBytes(32), ttlMs = 10 * 60 * 1000, perMinute = 30, now = Date.now, generate = randomText} = {}) => {
    const used = new Map();         // id -> when it expires (to forget it)
    const asked = new Map();        // address -> when it asked for its images of the last minute

    return {
        // A new image: {token, image (the SVG), expires}, or null if this address has asked for too many
        issue: (address = 'unknown') => {
            const recent = (asked.get(address) ?? []).filter(time => time > now() - 60 * 1000);
            asked.set(address, recent);
            if (recent.length >= perMinute) return null;
            recent.push(now());

            const answer = generate();
            const id = randomBytes(12).toString('base64url');
            const expires = now() + ttlMs;
            return {token: Buffer.from(JSON.stringify({id, expires, mac: mac(secret, id, expires, answer)})).toString('base64url'), image: renderSvg(answer), expires};
        },

        // Is this the answer to an image? ({token, text}) Each image can be tried once, right or wrong.
        verify: (answer) => {
            if (!answer || typeof answer.token !== 'string' || typeof answer.text !== 'string' || answer.token.length > 400 || answer.text.length > 40) return false;
            let token;
            try {
                token = JSON.parse(Buffer.from(answer.token, 'base64url').toString());
            } catch {
                return false;
            }
            if (!token || typeof token.id !== 'string' || token.id.length > 40 || typeof token.mac !== 'string' || !(token.expires > now())) return false;

            for (const [id, until] of used) if (until <= now()) used.delete(id);
            if (used.has(token.id)) return false;
            used.set(token.id, token.expires);          // spent from this moment: a wrong answer does not leave the image to be tried again

            const expected = Buffer.from(mac(secret, token.id, token.expires, normalize(answer.text)));
            const given = Buffer.from(token.mac);
            return expected.length === given.length && timingSafeEqual(expected, given);
        }
    };
};
