import {createServer} from '../lib/server.js';
import {createCaptcha, renderSvg} from '../lib/captcha.js';
import {createContact} from '../lib/contact.js';
import {createMemoryContactBackend} from '../lib/stores/memory.js';

describe('the captcha of the image', () => {
    let clock, captcha, answers;
    const token = (puzzle) => JSON.parse(Buffer.from(puzzle.token, 'base64url').toString());

    beforeEach(() => {
        clock = {time: 1_000_000};
        answers = ['K7M2A', 'TH4YW', 'P9R3N'];
        captcha = createCaptcha({secret: 'a secret for the tests', now: () => clock.time, generate: () => answers.shift() ?? 'AAAAA'});
    });

    it('accepts the characters of the image, whatever the case and the spaces, and only once', () => {
        const puzzle = captcha.issue();
        expect(captcha.verify({token: puzzle.token, text: ' k7m 2a '})).toBe(true);
        expect(captcha.verify({token: puzzle.token, text: 'K7M2A'})).toBe(false);      // the same image does not work twice
    });

    it('spends the image with a wrong answer, so that nobody can guess over the same one', () => {
        const puzzle = captcha.issue();
        expect(captcha.verify({token: puzzle.token, text: 'AAAAA'})).toBe(false);
        expect(captcha.verify({token: puzzle.token, text: 'K7M2A'})).toBe(false);      // not even the right one afterwards
    });

    it('does not take the answer of another image, an answer that is not there, or a token that is not one', () => {
        const [first, second] = [captcha.issue(), captcha.issue()];
        expect(captcha.verify({token: first.token, text: 'TH4YW'})).toBe(false);       // the answer of the second image
        expect(captcha.verify({token: second.token, text: 'TH4YW'})).toBe(true);
        for (const answer of [undefined, null, 'K7M2A', {}, {token: 5, text: 'K7M2A'}, {token: first.token}, {text: 'K7M2A'}, {token: 'not a token', text: 'K7M2A'}, {token: first.token, text: 'x'.repeat(100)}]) {
            expect(captcha.verify(answer)).toBe(false);
        }
    });

    it('cannot be forged: a token with another expiry, another id or the signature of another secret is not good', () => {
        const same = createCaptcha({secret: 'a secret for the tests', now: () => clock.time, generate: () => 'K7M2A'});
        const encode = (parts) => Buffer.from(JSON.stringify(parts)).toString('base64url');
        const forged = (change) => encode({...token(same.issue()), ...change});

        expect(same.verify({token: forged({expires: clock.time + 1e9}), text: 'K7M2A'})).toBe(false);       // a longer life
        expect(same.verify({token: forged({id: 'another'}), text: 'K7M2A'})).toBe(false);                    // another id
        expect(same.verify({token: forged({mac: '0'.repeat(64)}), text: 'K7M2A'})).toBe(false);              // a signature that is not one
        expect(same.verify({token: encode({id: 'x', expires: clock.time + 1e6, mac: 'x'}), text: 'K7M2A'})).toBe(false);

        const other = createCaptcha({secret: 'another secret', now: () => clock.time, generate: () => 'K7M2A'});
        expect(same.verify({token: other.issue().token, text: 'K7M2A'})).toBe(false);                        // the token of another server
        expect(same.verify({token: same.issue().token, text: 'K7M2A'})).toBe(true);                          // and a real one is good
    });

    it('does not say the answer in the token: the same image, asked twice, does not have the same signature for a guess that anybody can check', () => {
        const a = token(createCaptcha({secret: 'one', generate: () => 'K7M2A'}).issue());
        const b = token(createCaptcha({secret: 'two', generate: () => 'K7M2A'}).issue());
        expect(a.mac).not.toBe(b.mac);               // it depends on the secret: a list of all the answers cannot be tried against it
        expect(JSON.stringify(a)).not.toContain('K7M2A');
    });

    it('expires, and an expired one is refused', () => {
        const puzzle = captcha.issue();
        clock.time += 10 * 60 * 1000 + 1;
        expect(captcha.verify({token: puzzle.token, text: 'K7M2A'})).toBe(false);
    });

    it('gives a limited number of images per address and minute', () => {
        const limited = createCaptcha({perMinute: 3, now: () => clock.time});
        for (let i = 0; i < 3; i++) expect(limited.issue('1.2.3.4')).not.toBeNull();
        expect(limited.issue('1.2.3.4')).toBeNull();
        expect(limited.issue('5.6.7.8')).not.toBeNull();         // another address has its own
        clock.time += 61 * 1000;
        expect(limited.issue('1.2.3.4')).not.toBeNull();
    });

    it('draws the characters as strokes, never as text: nothing in the file says the answer', () => {
        const svg = renderSvg('K7M2A');
        expect(svg).toMatch(/^<svg /);
        expect(svg).not.toMatch(/<text|<script|<foreignObject|onload|href/i);
        expect(svg).not.toContain('K7M2A');
        expect((svg.match(/stroke-linecap="round" stroke-linejoin="round"/g) ?? []).length).toBe(5);     // one path for each character
        expect(renderSvg('K7M2A')).not.toBe(renderSvg('K7M2A'));     // and it is not the same twice
        for (const char of '2345679ACEFHJKMNPRTUWXY') expect(renderSvg(char.repeat(5))).toContain('<path');
    });

    it('chooses only characters that cannot be mistaken, and five of them', () => {
        const real = createCaptcha({now: () => clock.time});
        for (let i = 0; i < 40; i++) {
            const svg = real.issue(String(i)).image;
            expect((svg.match(/stroke-linejoin="round"/g) ?? []).length).toBe(5);
        }
    });
});

describe('the contact form with the captcha', () => {
    const setup = (options = {}) => {
        const backend = createMemoryContactBackend();
        const captcha = createCaptcha({generate: () => 'K7M2A', ...options});
        return {backend, captcha, contact: createContact({backend, captcha})};
    };

    it('refuses a message without the right characters and keeps nothing, and a mistake in the message does not spend the image', async () => {
        const {backend, captcha, contact} = setup();

        await expect(contact.send({message: 'hola'})).rejects.toMatchObject({status: 400, code: 'captcha'});
        await expect(contact.send({message: 'hola', captcha: {token: 'x', text: 'K7M2A'}})).rejects.toMatchObject({code: 'captcha'});
        await expect(contact.send({message: 'hola', captcha: null})).rejects.toMatchObject({code: 'captcha'});
        expect(await backend.list()).toEqual([]);

        const puzzle = captcha.issue();
        await expect(contact.send({message: '', captcha: {token: puzzle.token, text: 'K7M2A'}})).rejects.toMatchObject({code: 'empty-message'});      // not spent
        expect(await contact.send({message: 'hola', captcha: {token: puzzle.token, text: 'k7m2a'}})).toEqual({sent: true});
        await expect(contact.send({message: 'otra vez', captcha: {token: puzzle.token, text: 'K7M2A'}})).rejects.toMatchObject({code: 'captcha'});    // once only
        expect(await backend.list()).toHaveLength(1);
    });

    it('does not use up the limit of an address with messages that fail the captcha', async () => {
        const contact = createContact({backend: createMemoryContactBackend(), captcha: createCaptcha(), perHour: 1});
        for (let i = 0; i < 5; i++) await expect(contact.send({message: 'bot'}, {address: '9.9.9.9'})).rejects.toMatchObject({code: 'captcha'});
    });
});

describe('the captcha over HTTP', () => {
    const start = async (options) => {
        const backend = createMemoryContactBackend();
        const server = createServer({contact: createContact({backend, ...options})});
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        return {backend, base: `http://127.0.0.1:${server.address().port}`, stop: () => new Promise(resolve => server.close(resolve))};
    };

    it('hands out images, says in the public config that there is a captcha, and takes the form with the right characters', async () => {
        const {backend, base, stop} = await start({captcha: createCaptcha({generate: () => 'K7M2A'})});
        try {
            expect(await (await fetch(`${base}/api/public-config`)).json()).toMatchObject({contact: true, captcha: true});
            const response = await fetch(`${base}/api/captcha`);
            expect(response.headers.get('cache-control')).toBe('no-store');
            const {token, image} = await response.json();
            expect(image).toMatch(/^<svg /);

            const post = (body) => fetch(`${base}/api/contact`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
            const refused = await post({message: 'hola', captcha: {token, text: 'AAAAA'}});
            expect([refused.status, (await refused.json()).code]).toEqual([400, 'captcha']);
            const second = await (await fetch(`${base}/api/captcha`)).json();
            const accepted = await post({message: 'hola', captcha: {token: second.token, text: 'K7M2A'}});
            expect([accepted.status, await accepted.json()]).toEqual([200, {sent: true}]);
            expect(await backend.list()).toHaveLength(1);
        } finally {
            await stop();
        }
    });

    it('limits the images of each address, and has none where the form has no captcha', async () => {
        const limited = await start({captcha: createCaptcha({perMinute: 2})});
        try {
            expect([(await fetch(`${limited.base}/api/captcha`)).status, (await fetch(`${limited.base}/api/captcha`)).status]).toEqual([200, 200]);
            expect((await fetch(`${limited.base}/api/captcha`)).status).toBe(429);
        } finally {
            await limited.stop();
        }

        const plain = await start({});
        try {
            expect(await (await fetch(`${plain.base}/api/public-config`)).json()).toMatchObject({contact: true, captcha: false});
            expect((await fetch(`${plain.base}/api/captcha`)).status).not.toBe(200);
        } finally {
            await plain.stop();
        }
    });
});
