# Deploying the service

The service runs on Fly.io (app `on-duty-service`, deployed since 2026-11-27) against the Firebase project `doctorplan-9fb88`. Cloud Run is
the documented alternative and has not been tried. The container is checked locally (`docker build -t on-duty .`): without `FIREBASE_PROJECT_ID`
it refuses to start, with it it asks for a token (401 on `/api/config`).

To publish a new version of what is already running, see "Updating the Fly deployment" below.

## What runs where

- One container (`Dockerfile`) serves the API **and** the webapp (`web/index.html`).
- Firestore holds several things, with different owners (`firestore.rules`):
  - `userConfigs/{uid}`: the configuration of each user, written only by the server. Browsers never touch it.
  - `members/{uid}` and `invitations/{sha256 of the token}`: who may use the service and the invitations to join it (only the hash of each token), written only by the server. Being in `members` is what lets someone use their own folder in `users/{uid}` (see the rules).
  - `apiKeys/{sha256 of the key}`: personal API keys of the command line (only the hash is kept), written only by the server.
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
| `ADMIN_UIDS` | Comma-separated Firebase uids of the owner (Firebase console, Authentication, Users, "User UID"). They are always members, create invitations without limit and may run several calculations at once and grant credits by hand (`POST /api/admin/grant` with `{"uid", "amount"}` and the owner's token). **Set at least one: without it nobody new can register** |
| `PAYMENTS_ENABLED` | `true` (also `1`, `yes`, `on`) turns the payments on: credits are kept, reserved and charged, and the webapp shows prices and balance. Anything else, or unset, leaves the service completely free: no credits are kept, charged or shown. **Set it in production if credits should work** |
| `RESEND_API_KEY`, `CONTACT_FROM`, `CONTACT_TO` | The message form of the author's page (`/story`). With the three set, each message is emailed through [Resend](https://resend.com) to `CONTACT_TO`, from `CONTACT_FROM` (an address of a domain verified in Resend, e.g. `Pulse <hola@mail.juan-ramirez.es>`; the sender's own address goes in `Reply-To`). Without them the messages are still kept in Firestore (`contactMessages`, closed to browsers), just not emailed, and the server warns at start |
| `CAPTCHA_SECRET` | Signs the images of the contact form's captcha (five distorted characters that the server draws and the person types; no third party is asked). Optional: without it the secret is random for each run of the server. Set it, equal, if the service runs on more than one machine, or an image given by one would be refused by another |
| `ALLOWED_ORIGINS` | Comma-separated origins allowed to call the API from a browser, e.g. `https://on-duty.juan-ramirez.es` |
| `PORT` | Defaults to 8080 in the image |

Credentials for Firestore come from the service account of the runtime (Application Default Credentials): no key files.

## Steps (project `doctorplan-9fb88`, region `europe-southwest1`, Madrid)

1. **Billing budget alert** first (e.g. 10 EUR/month, alerts at 50 % and 100 %). A runaway loop must not become a bill.
2. Enable the APIs: `run.googleapis.com`, `artifactregistry.googleapis.com`, `cloudbuild.googleapis.com`, `firestore.googleapis.com`.
3. Create the Firestore database in native mode, in `europe-southwest1`, and publish the rules: `firebase deploy --only firestore:rules`
   (or paste `firestore.rules` in the console). The rules only let members use their folder: publish them together with the version that has invitations, and let existing users visit once (they become members by themselves) before anything else.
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

## On Fly.io (alternative to Cloud Run)

The same container runs on Fly.io; Firestore and the log-in stay on Google (Firebase project `doctorplan-9fb88`). `fly.toml` is in the repo:
one machine in Paris (`cdg`; Fly no longer provisions Madrid), 1 GB, **never stopped** (`auto_stop_machines = "off"`, `min_machines_running = 1`), because a job keeps
computing for minutes between requests and its state lives in the memory of the server. The app name `on-duty-service` must be free on Fly
(names are global): change it in `fly.toml` if it is not.

Differences with Cloud Run:

- No machine credentials: Firestore needs a **service account key**, given as the secret `GOOGLE_CREDENTIALS_JSON` (the whole JSON). The server
  stops at start if it is missing, broken or not a service account key (`firestoreOptions`, with tests). Never commit the key.
- Steps 1 and 2 of the list above are only needed for Firestore (enable `firestore.googleapis.com`); there is no Cloud Run, no Artifact Registry.

Steps (the Firebase ones are done in the console, by the owner of the project):

1. Firebase/Google Cloud console, project `doctorplan-9fb88`: create the Firestore database (native mode, `europe-southwest1`) and publish
   `firestore.rules`. Authentication: enable Google and Email link; add `on-duty.juan-ramirez.es` to the authorized domains.
2. Google Cloud console, IAM, service accounts: create one with the role **Cloud Datastore User** (read and write Firestore, nothing else) and
   download a JSON key. Keep it out of the repository and of any chat.
3. `fly apps create on-duty-service`, then
   `fly secrets set GOOGLE_CREDENTIALS_JSON="$(cat key.json)" -a on-duty-service`, then delete the downloaded key file.
4. `fly deploy -a on-duty-service` (builds the `Dockerfile` remotely). Check `https://on-duty-service.fly.dev/`: 200, and `/api/config` without a token: 401.
5. Domain: `fly certs add on-duty.juan-ramirez.es -a on-duty-service`; it prints the DNS records to create at the DNS provider (an `A` and an `AAAA`, or a `CNAME`).
   Create them at Piensa **only for this subdomain**: the records of `juan-ramirez.es`, `www`, `hillpace` and the mail are not touched.
6. Check from outside as in step 7 of the list above, and a log-in with a test account end to end.

### Updating the Fly deployment

The steps above were done once. For a new version:

1. Set any new secret first (`fly secrets set NAME=value -a on-duty-service`; each call restarts the machine). Besides `GOOGLE_CREDENTIALS_JSON`,
   the settings table lists `ADMIN_UIDS`, `CAPTCHA_SECRET`, `PAYMENTS_ENABLED` and the three Resend variables.
   `fly secrets list -a on-duty-service` shows the names that are set (never the values).
2. `fly deploy -a on-duty-service`.
3. Publish `firestore.rules` **right after** the deploy, not before: the new rules only let members use their folder, and the version that was
   running before does not know about members.
4. Check from outside: `/` is 200, `/api/config` without a token is 401, a log-in works, and a message sent from `/story` arrives (or, without Resend, is in
   the `contactMessages` collection).

Watch the bill: one always-on machine costs a few euros per month on Fly (see their pricing page), and Fly has no hard spending cap, so look at the dashboard after the first week.

## Open points before opening it to users

- Privacy policy and legal notice.
