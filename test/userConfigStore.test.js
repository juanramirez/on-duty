import {createUserConfigStore, MAX_CONFIG_BYTES, MAX_DOCTORS} from '../lib/user-config-store.js';
import {createMemoryBackend} from '../lib/stores/memory.js';
import {createFirestoreBackend} from '../lib/stores/firestore.js';
import {smallConfig} from './helpers.js';

const defaults = smallConfig([['ann', 'Ann'], ['bob', 'Bob']]);
const newStore = () => createUserConfigStore({backend: createMemoryBackend(), loadDefaults: async () => defaults});
const ids = (config) => config.doctors.map(d => d.id);

describe('per-user configuration', () => {
    it('gives a user who never saved anything the defaults', async () => {
        expect(ids(await newStore().get('u1'))).toEqual(['ann', 'bob']);
    });

    it("keeps each user's configuration apart: saving one never changes another", async () => {
        const store = newStore();
        await store.save('u1', smallConfig([['zoe', 'Zoe'], ['zed', 'Zed']]));

        expect(ids(await store.get('u1'))).toEqual(['zoe', 'zed']);
        expect(ids(await store.get('u2'))).toEqual(['ann', 'bob']);   // still the defaults

        await store.save('u2', smallConfig([['max', 'Max'], ['eva', 'Eva']]));
        expect(ids(await store.get('u1'))).toEqual(['zoe', 'zed']);
        expect(ids(await store.get('u2'))).toEqual(['max', 'eva']);
    });

    it('normalizes what it saves, and what it returns is not shared with the caller', async () => {
        const store = newStore();
        const saved = await store.save('u1', {...smallConfig([['  ann ', ' Ann '], ['abe', 'Abe']]), offsets: {ann: '2'}});

        expect(saved.doctors[0]).toMatchObject({id: 'ann', name: 'Ann'});
        expect(saved.offsets).toEqual({ann: 2});

        saved.doctors.push({id: 'intruder', name: 'Intruder'});
        expect(ids(await store.get('u1'))).toEqual(['ann', 'abe']);
    });

    it('rejects an invalid configuration with the reasons, and keeps the previous one', async () => {
        const store = newStore();
        await store.save('u1', smallConfig([['ann', 'Ann'], ['abe', 'Abe']]));
        const bad = {...smallConfig([['ann', 'Ann'], ['abe', 'Abe']]), dates: {notAvailableDates: {ghost: ['01/12/2026'], ann: ['31/02/2026']}, desiredDutyDates: {}, desiredFreeDates: {}}};

        await expect(store.save('u1', bad)).rejects.toMatchObject({
            message: 'Invalid configuration',
            details: expect.arrayContaining([expect.stringContaining('unknown doctor id "ghost"'), expect.stringContaining('invalid date "31/02/2026"')])
        });
        expect(ids(await store.get('u1'))).toEqual(['ann', 'abe']);
    });

    it('caps the number of doctors and the size of the configuration', async () => {
        const store = newStore();
        const many = smallConfig(Array.from({length: MAX_DOCTORS + 1}, (_, i) => [`d${i}`, `Doctor ${i}`]));
        await expect(store.save('u1', many)).rejects.toMatchObject({details: [expect.stringContaining('at most')]});

        const huge = smallConfig([['ann', 'Ann'], ['abe', 'Abe']]);
        huge.doctors[0].name = 'x'.repeat(MAX_CONFIG_BYTES);
        await expect(store.save('u1', huge)).rejects.toMatchObject({details: ['configuration is too large']});
    });
});

describe('Firestore backend', () => {
    // a stand-in for the @google-cloud/firestore client
    const fakeFirestore = () => {
        const docs = new Map();
        return {
            docs,
            collection: (name) => ({
                doc: (id) => ({
                    get: async () => ({exists: docs.has(`${name}/${id}`), data: () => docs.get(`${name}/${id}`)}),
                    set: async (data) => { docs.set(`${name}/${id}`, data); }
                })
            })
        };
    };

    it('keeps one document per user in userConfigs, with the configuration and when it was saved', async () => {
        const client = fakeFirestore();
        const store = createUserConfigStore({backend: createFirestoreBackend({client}), loadDefaults: async () => defaults});
        await store.save('uid-123', smallConfig([['zoe', 'Zoe'], ['zed', 'Zed']]));

        expect([...client.docs.keys()]).toEqual(['userConfigs/uid-123']);
        expect(client.docs.get('userConfigs/uid-123').updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(ids(await store.get('uid-123'))).toEqual(['zoe', 'zed']);
        expect(ids(await store.get('uid-456'))).toEqual(['ann', 'bob']);
    });
});
