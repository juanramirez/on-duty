// Firestore backend: one document per user in the "userConfigs" collection, written only by the server (it runs with its own
// service credentials, or those of the Google Cloud machine it runs on). The collection must be closed to browsers in the
// Firestore security rules: `match /userConfigs/{doc} { allow read, write: if false; }`.
export const USER_CONFIGS_COLLECTION = 'userConfigs';

// `client` is a @google-cloud/firestore Firestore (or anything with the same collection().doc() get/set API)
export const createFirestoreBackend = ({client}) => {
    const doc = (uid) => client.collection(USER_CONFIGS_COLLECTION).doc(uid);

    return {
        load: async (uid) => {
            const snapshot = await doc(uid).get();
            return snapshot.exists ? snapshot.data().config : null;
        },
        save: async (uid, config) => {
            await doc(uid).set({config, updatedAt: new Date().toISOString()});
        }
    };
};

export const createFirestoreBackendFor = async ({projectId}) => {
    const {Firestore} = await import('@google-cloud/firestore');
    return createFirestoreBackend({client: new Firestore({projectId})});
};
