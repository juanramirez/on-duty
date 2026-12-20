// Server settings from the environment.
//
//   FIREBASE_PROJECT_ID   production: log-in required (Firebase ID tokens of that project) and configurations kept in Firestore
//   ALLOWED_ORIGINS       comma-separated origins allowed to call the API from a browser (production)
//   ADMIN_UIDS            comma-separated Firebase uids of the owner(s): several calculations at once, and grant credits by hand
//   PAYMENTS_ENABLED      "true" (or 1, yes, on) turns the payments on. Anything else, or unset, leaves the service free: no credits are kept, charged or shown
//   RESEND_API_KEY        the contact form of the author's page emails each message through Resend; without it the messages are only kept
//   CONTACT_FROM          the sender of those emails (an address of a domain verified in Resend), e.g. "On-duty <hola@example.com>"
//   CONTACT_TO            who receives them
//   CAPTCHA_SECRET        signs the challenges of the contact form's captcha; random for each run if unset (set it, equal, when there are several instances)
//   HOST, PORT            where to listen (default 127.0.0.1:3000)
//
// Without FIREBASE_PROJECT_ID the server is the old local single-user one (no log-in, config/*.js), and it refuses to listen on
// anything but the local machine: an open server must never be exposed.
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export const serverSettings = (env) => {
    const host = env.HOST || '127.0.0.1';
    const port = Number(env.PORT || 3000);
    const projectId = env.FIREBASE_PROJECT_ID || null;
    const allowedOrigins = projectId
        ? String(env.ALLOWED_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean)
        : ['*'];

    const adminUids = String(env.ADMIN_UIDS || '').split(',').map(uid => uid.trim()).filter(Boolean);

    const paymentsEnabled = ['true', '1', 'yes', 'on'].includes(String(env.PAYMENTS_ENABLED ?? '').trim().toLowerCase());

    if (!projectId && !LOCAL_HOSTS.has(host)) {
        throw new Error(`Refusing to listen on ${host} without log-in: set FIREBASE_PROJECT_ID, or use HOST=127.0.0.1`);
    }

    const contact = env.RESEND_API_KEY && env.CONTACT_FROM && env.CONTACT_TO
        ? {apiKey: env.RESEND_API_KEY.trim(), from: env.CONTACT_FROM.trim(), to: env.CONTACT_TO.trim()}
        : null;

    const captchaSecret = env.CAPTCHA_SECRET?.trim() || null;

    return {host, port, projectId, allowedOrigins, adminUids, paymentsEnabled, contact, captchaSecret};
};
