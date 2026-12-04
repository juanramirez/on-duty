// Who is calling? Firebase Auth ID tokens (the Google login of the webapp) are verified here, on the server, against Google's public
// keys: signature, issuer (our Firebase project), audience (our Firebase project) and expiry. No service credentials are needed.
import {createRemoteJWKSet, jwtVerify} from 'jose';

const GOOGLE_KEYS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export class AuthError extends Error {}

const bearerToken = (req) => {
    const match = String(req.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i);
    if (!match) throw new AuthError('Authentication required');
    return match[1];
};

// `keys` are Google's public keys; tests pass their own.
export const createFirebaseAuth = ({projectId, keys = createRemoteJWKSet(new URL(GOOGLE_KEYS_URL))}) => ({
    async authenticate(req) {
        const token = bearerToken(req);
        let payload;
        try {
            ({payload} = await jwtVerify(token, keys, {algorithms: ['RS256'], issuer: `https://securetoken.google.com/${projectId}`, audience: projectId}));
        } catch {
            throw new AuthError('Invalid or expired token');
        }
        if (typeof payload.sub !== 'string' || payload.sub === '') throw new AuthError('Invalid token');

        return {uid: payload.sub, email: payload.email ?? null, emailVerified: payload.email_verified === true};
    }
});

// Local single-user development: everybody is the same user.
export const createNoAuth = ({uid = 'local'} = {}) => ({
    authenticate: async () => ({uid, email: null, emailVerified: false})
});
