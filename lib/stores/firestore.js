// Firestore backend: one document per user in the "userConfigs" collection, written only by the server (it runs with its own
// service credentials, or those of the Google Cloud machine it runs on). The collection must be closed to browsers in the
// Firestore security rules (see firestore.rules). The browser keeps its own things (preferences, history of schedules) in the folder
// users/{uid}; the server reads and deletes it only to export or erase everything about a person.
export const USER_CONFIGS_COLLECTION = 'userConfigs';
export const USER_FOLDERS_COLLECTION = 'users';

// Firestore timestamps (anything with toDate) as ISO text, so the data can be written out as JSON
const plain = (data) => Object.fromEntries(Object.entries(data).map(([key, value]) =>
    [key, typeof value?.toDate === 'function' ? value.toDate().toISOString() : value]));

// `client` is a @google-cloud/firestore Firestore (or anything with the same collection().doc() get/set API)
export const createFirestoreBackend = ({client}) => {
    const doc = (uid) => client.collection(USER_CONFIGS_COLLECTION).doc(uid);
    const folder = (uid) => client.collection(USER_FOLDERS_COLLECTION).doc(uid);

    return {
        load: async (uid) => {
            const snapshot = await doc(uid).get();
            return snapshot.exists ? snapshot.data().config : null;
        },
        save: async (uid, config) => {
            await doc(uid).set({config, updatedAt: new Date().toISOString()});
        },

        // Everything kept about a person: their configuration and what the webapp keeps in their folder
        exportData: async (uid) => {
            const snapshot = await doc(uid).get();
            const settings = await folder(uid).collection('settings').get();
            const schedules = await folder(uid).collection('schedules').get();
            return {
                config: snapshot.exists ? snapshot.data().config : null,
                settings: Object.fromEntries(settings.docs.map(item => [item.id, plain(item.data())])),
                schedules: schedules.docs.map(item => ({id: item.id, ...plain(item.data())}))
            };
        },
        // ...and its erasure (the folder with everything below it)
        deleteData: async (uid) => {
            await client.recursiveDelete(folder(uid));
            await doc(uid).delete();
        }
    };
};

// Options for the Firestore client. On Google Cloud the credentials come from the machine itself; anywhere else (Fly.io...)
// the JSON of a service account key goes in GOOGLE_CREDENTIALS_JSON (a secret, never a file in the image).
export const firestoreOptions = ({projectId, env = process.env}) => {
    const json = env.GOOGLE_CREDENTIALS_JSON;
    if (!json) return {projectId};
    let credentials;
    try { credentials = JSON.parse(json); } catch { throw new Error('GOOGLE_CREDENTIALS_JSON is not valid JSON'); }
    if (!credentials.client_email || !credentials.private_key) throw new Error('GOOGLE_CREDENTIALS_JSON is not a service account key (client_email and private_key are missing)');
    return {projectId, credentials: {client_email: credentials.client_email, private_key: credentials.private_key}};
};

export const createFirestoreBackendFor = async ({projectId}) => {
    const {Firestore} = await import('@google-cloud/firestore');
    return createFirestoreBackend({client: new Firestore(firestoreOptions({projectId}))});
};
