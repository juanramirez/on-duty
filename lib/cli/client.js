// A small client of the REST API, for the command line. The key is only ever sent over https (or to this same machine).
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export class ApiError extends Error {
    constructor(message, {status = 0, payload = {}} = {}) {
        super(message);
        this.status = status;
        this.payload = payload;
    }
}

export const normalizeUrl = (value) => {
    let url;
    try { url = new URL(value); } catch { throw new ApiError(`"${value}" is not a valid address (e.g. https://on-duty.example.org)`); }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
        throw new ApiError('The API key would travel unencrypted: use an https:// address (http:// is only accepted for localhost)');
    }
    return url.origin;
};

// What the person should do about each kind of refusal
const explain = (status, payload) => {
    const details = Array.isArray(payload.details) && payload.details.length > 0 ? ` ${payload.details.join(' ')}` : '';
    switch (payload.code ?? status) {
        case 401: return 'The API key is not valid (it may have been revoked). Create a new one on the website and run `on-duty login`.';
        case 'login-required': return 'This can only be done on the website, signed in; an API key cannot do it.';
        case 'not-registered': return 'This account is not registered. Register on the website with an invitation first.';
        case 'no-credits': return `Not enough credits: this needs ${payload.price} and you have ${payload.balance}. Top up from the website.`;
        case 'already-running': return 'You already have a calculation running. Wait for it to end (or cancel it) and try again.';
        case 'rate-limit': case 'busy': return `${payload.error}.`;
        case 'infeasible': return 'The hard constraints cannot be met for this month. Review the configuration, or use --allow-infeasible to calculate anyway.';
        default: return `${payload.error || `Request failed (${status})`}.${details}`;
    }
};

export const createClient = ({url, key, fetchImpl = fetch}) => {
    const base = normalizeUrl(url);

    const request = async (path, {method = 'GET', body} = {}) => {
        let response;
        try {
            response = await fetchImpl(base + path, {
                method,
                headers: {authorization: `Bearer ${key}`, ...(body !== undefined ? {'content-type': 'application/json'} : {})},
                body: body !== undefined ? JSON.stringify(body) : undefined
            });
        } catch (err) {
            throw new ApiError(`Could not reach ${base}: ${err.cause?.code || err.message}`);
        }
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new ApiError(explain(response.status, payload), {status: response.status, payload});
        return payload;
    };

    return {
        credits: () => request('/api/credits'),
        quote: (month) => request(`/api/quote?month=${encodeURIComponent(month)}`),
        getConfig: () => request('/api/config'),
        putConfig: (config) => request('/api/config', {method: 'PUT', body: config}),
        startJob: ({month, allowInfeasible}) => request('/api/schedule-jobs', {method: 'POST', body: {month, allowInfeasible}}),
        getJob: (id) => request(`/api/schedule-jobs/${encodeURIComponent(id)}`),
        cancelJob: (id) => request(`/api/schedule-jobs/${encodeURIComponent(id)}/cancel`, {method: 'POST'})
    };
};
