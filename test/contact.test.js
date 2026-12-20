import {createServer} from '../lib/server.js';
import {createContact, MAX_MESSAGE_LENGTH, MESSAGES_PER_HOUR} from '../lib/contact.js';
import {createResendMailer} from '../lib/mailer.js';
import {createMemoryContactBackend} from '../lib/stores/memory.js';

const setup = ({failMail = false, perHour} = {}) => {
    const backend = createMemoryContactBackend();
    const mails = [];
    const mailer = {send: async mail => { if (failMail) throw new Error('mail down'); mails.push(mail); }};
    let time = new Date('2026-12-03T10:00:00Z');
    const contact = createContact({backend, mailer, now: () => time, ...(perHour ? {perHour} : {})});
    return {backend, mails, contact, advance: (ms) => { time = new Date(time.getTime() + ms); }};
};

describe('the contact form', () => {
    it('keeps each message and emails it to the owner, to be answered to the sender', async () => {
        const {backend, mails, contact} = setup();
        expect(await contact.send({name: ' Ana ', email: 'ana@example.com', message: ' Hola, me encanta '}, {address: '1.1.1.1'})).toEqual({sent: true});

        const [kept] = await backend.list();
        expect(kept).toMatchObject({name: 'Ana', email: 'ana@example.com', message: 'Hola, me encanta', emailed: true});
        expect(JSON.stringify(kept)).not.toContain('1.1.1.1');            // the address is not kept
        expect(mails).toHaveLength(1);
        expect(mails[0]).toMatchObject({replyTo: 'ana@example.com', subject: 'On-duty: message from Ana'});
        expect(mails[0].text).toContain('Hola, me encanta');
    });

    it('takes messages without name or email', async () => {
        const {backend, mails, contact} = setup();
        await contact.send({message: 'Solo un saludo'});
        expect(await backend.list()).toEqual([expect.objectContaining({name: null, email: null, emailed: true})]);
        expect(mails[0].replyTo).toBeNull();
    });

    it('does not lose a message when the email fails: it stays kept, marked as not emailed, and the person is told it arrived', async () => {
        const {backend, contact} = setup({failMail: true});
        const logged = console.error;
        console.error = () => {};
        try {
            expect(await contact.send({message: 'Importante'})).toEqual({sent: true});
        } finally {
            console.error = logged;
        }
        expect(await backend.list()).toEqual([expect.objectContaining({message: 'Importante', emailed: false})]);
    });

    it('refuses what is not a message, a wrong email or a message that is too long', async () => {
        const {backend, contact} = setup();
        await expect(contact.send({message: '   '})).rejects.toMatchObject({status: 400, code: 'empty-message'});
        await expect(contact.send({})).rejects.toMatchObject({status: 400, code: 'empty-message'});
        await expect(contact.send({message: 'hola', email: 'not an email'})).rejects.toMatchObject({status: 400, code: 'invalid-email'});
        await expect(contact.send({message: 'x'.repeat(MAX_MESSAGE_LENGTH + 1)})).rejects.toMatchObject({status: 400, code: 'message-too-long'});
        expect(await backend.list()).toEqual([]);
    });

    it('answers a robot (the field nobody sees filled) as if it had worked, and keeps and sends nothing', async () => {
        const {backend, mails, contact} = setup();
        expect(await contact.send({message: 'Buy cheap pills', website: 'http://spam.example'})).toEqual({sent: true});
        expect(await backend.list()).toEqual([]);
        expect(mails).toEqual([]);
    });

    it('limits the messages of each address per hour, and lets it write again after it', async () => {
        const {backend, contact, advance} = setup();
        for (let i = 0; i < MESSAGES_PER_HOUR; i++) await contact.send({message: `m${i}`}, {address: '2.2.2.2'});
        await expect(contact.send({message: 'one more'}, {address: '2.2.2.2'})).rejects.toMatchObject({status: 429, code: 'rate-limit'});
        await contact.send({message: 'another address'}, {address: '3.3.3.3'});        // others are not affected
        advance(61 * 60 * 1000);
        await contact.send({message: 'an hour later'}, {address: '2.2.2.2'});
        expect(await backend.list()).toHaveLength(MESSAGES_PER_HOUR + 2);
    });
});

describe('the Resend mailer', () => {
    it('posts the email with the key, to the owner, with reply_to only when there is one', async () => {
        const calls = [];
        const fetchImpl = async (url, init) => { calls.push({url, init, body: JSON.parse(init.body)}); return {ok: true}; };
        const mailer = createResendMailer({apiKey: 're_key', from: 'On-duty <hola@example.com>', to: 'owner@example.com', fetchImpl});
        await mailer.send({subject: 'S', text: 'T', replyTo: 'ana@example.com'});
        await mailer.send({subject: 'S', text: 'T'});
        expect(calls[0].url).toBe('https://api.resend.com/emails');
        expect(calls[0].init.headers.authorization).toBe('Bearer re_key');
        expect(calls[0].body).toEqual({from: 'On-duty <hola@example.com>', to: ['owner@example.com'], subject: 'S', text: 'T', reply_to: 'ana@example.com'});
        expect(calls[1].body).not.toHaveProperty('reply_to');
    });

    it('fails when Resend refuses', async () => {
        const mailer = createResendMailer({apiKey: 'k', from: 'f', to: 't', fetchImpl: async () => ({ok: false, status: 403})});
        await expect(mailer.send({subject: 'S', text: 'T'})).rejects.toThrow('Resend answered 403');
    });
});

describe('the contact form over HTTP', () => {
    let server, base, mails, backend;
    const post = (body) => fetch(`${base}/api/contact`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});

    beforeAll(async () => {
        const parts = setup();
        backend = parts.backend; mails = parts.mails;
        server = createServer({contact: parts.contact});
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${server.address().port}`;
    });
    afterAll(() => new Promise(resolve => server.close(resolve)));

    it('takes a message without logging in, and the public config says the form exists', async () => {
        expect((await (await fetch(`${base}/api/public-config`)).json()).contact).toBe(true);
        const response = await post({name: 'Ana', message: 'Hola'});
        expect([response.status, await response.json()]).toEqual([200, {sent: true}]);
        expect(mails).toHaveLength(1);
        expect(await backend.list()).toHaveLength(1);
    });

    it('answers what is wrong with a clear code', async () => {
        const response = await post({message: ''});
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({code: 'empty-message'});
    });

    it('does not exist without the contact (local use), and the config says so', async () => {
        const plain = createServer({});
        await new Promise(resolve => plain.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${plain.address().port}`;
        try {
            expect((await (await fetch(`${url}/api/public-config`)).json()).contact).toBe(false);
            expect((await fetch(`${url}/api/contact`, {method: 'POST', body: '{}'})).status).not.toBe(200);
        } finally {
            await new Promise(resolve => plain.close(resolve));
        }
    });
});
