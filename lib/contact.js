// The message form of the author's page: anybody may write, nobody needs to log in.
//
// - Every message is kept (the backup) and then emailed to the owner. If the email fails the message is not lost: it stays kept, marked
//   as not emailed, and the person is told it arrived.
// - What keeps a public form from becoming a spam gun: a field no person sees (`website`: if it comes filled, a robot did it, and it
//   is answered as if it had worked, so it learns nothing), a limit of messages per address and hour, and a size limit.
// - Where the server has a captcha (lib/captcha.js) a message needs the characters of its image. It is checked after the message
//   itself, so a forgotten field does not spend the answer.
// - The address of the sender is not kept: it is only used for the limit, in memory.
import {randomUUID} from 'node:crypto';

export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_NAME_LENGTH = 80;
export const MAX_EMAIL_LENGTH = 120;
export const MESSAGES_PER_HOUR = 5;

const refused = (message, status, code) => Object.assign(new Error(message), {status, code});
const looksLikeEmail = (text) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);

// `backend`: put(id, record), update(id, fields)
// `mailer`: send({subject, text, replyTo}) (or null: the messages are only kept)
// `captcha`: createCaptcha() (or null: no captcha)
export const createContact = ({backend, mailer = null, captcha = null, now = () => new Date(), perHour = MESSAGES_PER_HOUR}) => {
    const sent = new Map();         // address -> when its messages of the last hour were sent

    const withinLimit = (address) => {
        const hourAgo = now().getTime() - 60 * 60 * 1000;
        const recent = (sent.get(address) ?? []).filter(time => time > hourAgo);
        if (recent.length >= perHour) {
            sent.set(address, recent);
            return false;
        }
        sent.set(address, [...recent, now().getTime()]);
        return true;
    };

    return {
        hasMailer: mailer !== null,
        captcha,

        async send({name, email, message, website, captcha: solution} = {}, {address = 'unknown'} = {}) {
            if (website) return {sent: true};           // a robot filled the field nobody sees

            const text = String(message ?? '').trim();
            if (!text) throw refused('Write a message', 400, 'empty-message');
            if (text.length > MAX_MESSAGE_LENGTH) throw refused(`The message can have up to ${MAX_MESSAGE_LENGTH} characters`, 400, 'message-too-long');
            const from = String(email ?? '').trim();
            if (from && (from.length > MAX_EMAIL_LENGTH || !looksLikeEmail(from))) throw refused('That email does not look right', 400, 'invalid-email');
            const who = String(name ?? '').trim().slice(0, MAX_NAME_LENGTH);
            if (captcha && !captcha.verify(solution)) throw refused('The captcha is not valid or has expired', 400, 'captcha');
            if (!withinLimit(address)) throw refused('Too many messages for now, try again later', 429, 'rate-limit');

            const record = {id: randomUUID(), name: who || null, email: from || null, message: text, createdAt: now().toISOString(), emailed: false};
            await backend.put(record.id, record);

            if (mailer) {
                try {
                    await mailer.send({
                        subject: `On-duty: message from ${who || from || 'someone'}`,
                        text: `${text}\n\n—\n${who || '(no name)'} <${from || 'no email'}>`,
                        replyTo: from || null
                    });
                    await backend.update(record.id, {emailed: true});
                } catch (err) {
                    console.error('Could not email a message of the contact form (it is kept):', err.message);
                }
            }
            return {sent: true};
        }
    };
};
