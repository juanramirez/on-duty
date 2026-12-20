import {describe, test, expect} from '@jest/globals';
import {firestoreOptions} from '../lib/stores/firestore.js';

const key = JSON.stringify({type: 'service_account', client_email: 'svc@p.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n', project_id: 'p'});

describe('firestoreOptions', () => {
    test('without GOOGLE_CREDENTIALS_JSON only the project is given: the machine\'s own credentials are used', () => {
        expect(firestoreOptions({projectId: 'p', env: {}})).toEqual({projectId: 'p'});
    });

    test('with GOOGLE_CREDENTIALS_JSON the service account is used, and only what is needed of it', () => {
        const options = firestoreOptions({projectId: 'p', env: {GOOGLE_CREDENTIALS_JSON: key}});
        expect(options.projectId).toBe('p');
        expect(Object.keys(options.credentials).sort()).toEqual(['client_email', 'private_key']);
        expect(options.credentials.client_email).toBe('svc@p.iam.gserviceaccount.com');
    });

    test('a broken or incomplete secret stops the server at start instead of failing on the first request', () => {
        expect(() => firestoreOptions({projectId: 'p', env: {GOOGLE_CREDENTIALS_JSON: '{nope'}})).toThrow(/not valid JSON/);
        expect(() => firestoreOptions({projectId: 'p', env: {GOOGLE_CREDENTIALS_JSON: '{"type":"service_account"}'}})).toThrow(/client_email/);
    });

    test('the error never repeats the secret', () => {
        try { firestoreOptions({projectId: 'p', env: {GOOGLE_CREDENTIALS_JSON: '{"private_key":"SECRET"'}}); } catch (e) { expect(e.message).not.toContain('SECRET'); }
    });
});
