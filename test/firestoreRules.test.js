import {readFileSync} from 'node:fs';

// Regression: the first version of the rules denied everything, which broke the history of schedules and the preferences
// that the webapp keeps in users/{uid} from the browser. (The rules themselves cannot run here: no emulator.)
const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const block = (path) => rules.match(new RegExp(`match ${escapeRegExp(path)} \\{([^}]*)\\}`))?.[1] ?? '';

describe('firestore.rules', () => {
    it('lets each member read and write only their own folder users/{uid}, and nobody who is not a member', () => {
        expect(block('/users/{uid}/{document=**}')).toMatch(/allow read, write: if request\.auth != null && request\.auth\.uid == uid\s+&& exists\(\/databases\/\$\(database\)\/documents\/members\/\$\(request\.auth\.uid\)\);/);
    });

    it('keeps the members and the invitations (only the hashes of their tokens) away from browsers', () => {
        expect(block('/members/{document}')).toMatch(/allow read, write: if false;/);
        expect(block('/invitations/{document}')).toMatch(/allow read, write: if false;/);
    });

    it('keeps the configurations (userConfigs) away from browsers', () => {
        expect(block('/userConfigs/{document}')).toMatch(/allow read, write: if false;/);
    });

    it('keeps the credits, the ledger and the open reserves away from browsers (only the server touches them)', () => {
        expect(block('/credits/{document=**}')).toMatch(/allow read, write: if false;/);
        expect(block('/creditHolds/{document}')).toMatch(/allow read, write: if false;/);
    });

    it('keeps the API keys (only their hashes) away from browsers', () => {
        expect(block('/apiKeys/{document}')).toMatch(/allow read, write: if false;/);
    });

    it('keeps the messages of the contact form away from browsers', () => {
        expect(block('/contactMessages/{document}')).toMatch(/allow read, write: if false;/);
    });

    it('denies everything else', () => {
        expect(block('/{document=**}')).toMatch(/allow read, write: if false;/);
    });

    it('uses every path of the webapp (users/{uid}/settings and users/{uid}/schedules are inside the allowed folder)', () => {
        const webapp = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
        const roots = new Set([...webapp.matchAll(/db\.collection\('(\w+)'\)/g)].map(match => match[1]));
        expect([...roots]).toEqual(['users']);
    });
});
