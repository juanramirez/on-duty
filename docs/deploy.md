# Deploying the service

Nothing here has been run against a real Google Cloud project yet: it is the checklist for doing it. The container itself has been built
and checked locally (`docker build -t on-duty .`): without `FIREBASE_PROJECT_ID` it refuses to start, with it it asks for a token (401 on `/api/config`).

## What runs where

- One container (`Dockerfile`) serves the API **and** the webapp (`web/index.html`).
- Firestore holds two things, with different owners (`firestore.rules`):
  - `userConfigs/{uid}`: the configuration of each user, written only by the server. Browsers never touch it.
  - `users/{uid}/settings` and `users/{uid}/schedules`: preferences and the history of calculated schedules, which the webapp
    reads and writes itself, each person only in their own folder.
- Jobs live in the memory of the server and each one runs in its own process for minutes. Therefore:
  - **exactly one instance** (`max-instances=1`); a second one would not know the jobs of the first;
  - **CPU always allocated** (a job keeps computing between requests), so on Cloud Run: `--no-cpu-throttling`;
  - memory: the algorithm keeps 3 islands of 1000 candidates; start with 1 GiB and watch it.

## The page's libraries

The page serves its own copies of Tailwind's CSS, Chart.js and the Firebase SDK (`web/vendor`, committed), so visiting it does not
reveal anything to CDNs. After changing the markup of `web/index.html` or a library version, run `npm run build:web` and commit the
result. (Signing in still talks to Google, as it must.)

## Settings (environment)

| Variable | Meaning |
| --- | --- |
| `FIREBASE_PROJECT_ID` | Required. Turns on log-in (Firebase ID tokens of that project) and Firestore |
| `ALLOWED_ORIGINS` | Comma-separated origins allowed to call the API from a browser, e.g. `https://on-duty.juan-ramirez.es` |
| `PORT` | Defaults to 8080 in the image |

Credentials for Firestore come from the service account of the runtime (Application Default Credentials): no key files.

## Steps (project `doctorplan-9fb88`, region `europe-southwest1`, Madrid)

1. **Billing budget alert** first (e.g. 10 EUR/month, alerts at 50 % and 100 %). A runaway loop must not become a bill.
2. Enable the APIs: `run.googleapis.com`, `artifactregistry.googleapis.com`, `cloudbuild.googleapis.com`, `firestore.googleapis.com`.
3. Create the Firestore database in native mode, in `europe-southwest1`, and publish the rules: `firebase deploy --only firestore:rules`
   (or paste `firestore.rules` in the console).
4. Firebase console, Authentication:
   - enable the **Google** provider and the **Email link (passwordless)** provider;
   - *Authorized domains*: add the domain that serves the webapp (not only `localhost`).
5. Build and deploy:

   ```sh
   gcloud run deploy on-duty --source . --region europe-southwest1 \
     --max-instances 1 --min-instances 0 --no-cpu-throttling --memory 1Gi \
     --set-env-vars FIREBASE_PROJECT_ID=doctorplan-9fb88,ALLOWED_ORIGINS=https://<domain-of-the-webapp> \
     --allow-unauthenticated
   ```

   `--allow-unauthenticated` is right: the log-in is the application's own (Firebase tokens, checked by the server), not Google's IAM.
6. Map the subdomain (`on-duty.juan-ramirez.es`) to the service and add the DNS record at the DNS provider.
7. Check it from outside: `GET /` is 200, `GET /api/config` without a token is 401, and a log-in with a test account works end to end.

## Open points before opening it to users

- Phase 2: credits, server-side cost and caps (population, generations) per job, one job at a time per user.
- Privacy policy and legal notice.
- A way to remove the data of a user (configuration in Firestore) on request.
