import {generateKeyPair, SignJWT} from 'jose';
import {AuthError, createFirebaseAuth, createNoAuth} from '../lib/auth.js';

const PROJECT = 'doctorplan-test';
const {publicKey, privateKey} = await generateKeyPair('RS256');
const other = await generateKeyPair('RS256');

const token = async ({key = privateKey, sub = 'uid-1', iss = `https://securetoken.google.com/${PROJECT}`, aud = PROJECT, exp = '1h', alg = 'RS256', claims = {email: 'ann@example.test', email_verified: true}} = {}) =>
    new SignJWT(claims).setProtectedHeader({alg}).setSubject(sub).setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime(exp).sign(key);
const request = (bearer) => ({headers: bearer ? {authorization: `Bearer ${bearer}`} : {}});
const auth = createFirebaseAuth({projectId: PROJECT, keys: publicKey});

describe('Firebase ID token verification', () => {
    it('accepts a valid token and says who it is', async () => {
        await expect(auth.authenticate(request(await token()))).resolves.toEqual({uid: 'uid-1', email: 'ann@example.test', emailVerified: true});
    });

    it('refuses a request without a token, or with something that is not a bearer token', async () => {
        await expect(auth.authenticate(request(null))).rejects.toBeInstanceOf(AuthError);
        await expect(auth.authenticate({headers: {authorization: 'Basic abc'}})).rejects.toBeInstanceOf(AuthError);
        await expect(auth.authenticate(request('not-a-jwt'))).rejects.toBeInstanceOf(AuthError);
    });

    it.each([
        ['signed with somebody else\'s key', () => token({key: other.privateKey})],
        ['issued for another Firebase project', () => token({iss: 'https://securetoken.google.com/other-project', aud: 'other-project'})],
        ['for another audience', () => token({aud: 'other-project'})],
        ['from another issuer', () => token({iss: 'https://evil.example.test'})],
        ['expired', () => token({exp: Math.floor(Date.now() / 1000) - 60})],
        ['without a subject', () => token({sub: ''})]
    ])('refuses a token %s', async (_label, make) => {
        await expect(auth.authenticate(request(await make()))).rejects.toBeInstanceOf(AuthError);
    });

    it('refuses an unsigned token (alg none)', async () => {
        const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
        const unsigned = `${part({alg: 'none'})}.${part({sub: 'uid-1', iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, exp: 9999999999})}.`;
        await expect(auth.authenticate(request(unsigned))).rejects.toBeInstanceOf(AuthError);
    });
});

describe('local development without login', () => {
    it('is always the same user', async () => {
        await expect(createNoAuth().authenticate({headers: {}})).resolves.toMatchObject({uid: 'local'});
    });
});
