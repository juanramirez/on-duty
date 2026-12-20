// Sends email through Resend (https://resend.com): one POST with the API key. Nothing else of the service depends on it.
export const createResendMailer = ({apiKey, from, to, fetchImpl = fetch}) => ({
    async send({subject, text, replyTo = null}) {
        const response = await fetchImpl('https://api.resend.com/emails', {
            method: 'POST',
            headers: {authorization: `Bearer ${apiKey}`, 'content-type': 'application/json'},
            body: JSON.stringify({from, to: [to], subject, text, ...(replyTo ? {reply_to: replyTo} : {})})
        });
        if (!response.ok) throw new Error(`Resend answered ${response.status}`);
    }
});
