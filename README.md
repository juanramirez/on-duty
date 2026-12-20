# <img src="web/vendor/logo.svg" alt="" width="48" height="48" align="absmiddle"/> On-duty
**On-duty** is an open-source on-duty schedule organizer for hospital services built with NodeJS. It was started in early 2020 to reduce the time, energy and discussions that on-duty scheduling consumed in a paediatric hospital service. _On-duty_ takes into account doctor preferences, availability constraints and fairness criteria to generate optimal on-duty schedules using [evolutionary algorithms](https://en.wikipedia.org/wiki/Evolutionary_algorithm).

Theoretically, a similar approach could be used to organize on-duty days in any kind of professional service which requires someone to always be on-duty.

## Installation

```bash
yarn install
```

## Usage

```bash
yarn start -- --month YYYY-MM
```

For example, to generate the schedule for March 2024:

```bash
yarn start -- --month 2024-03
```

### Command line as a client of the service

The same command is also a client of the REST API of a running service (yours, or a hosted one), with a personal API key:

```bash
pulse login --url https://on-duty.example.com   # asks for the key (create it on the website: "API keys", shown once)
pulse credits                                    # balance and latest movements
pulse quote --month 2026-12                      # what a calculation costs at most
pulse generate --month 2026-12 --out plan.txt    # calculate on the service (Ctrl+C keeps the best schedule so far)
pulse config get --out config.json               # your doctors, dates and weights...
pulse config put config.json                     # ...edited, and back
```

(`yarn link` or `npm link` installs the `pulse` command (also available as `pulso`, the Spanish name, and `on-duty`, the old one); otherwise use `node lib/index.js ...`.) `pulse --month YYYY-MM` without a command, and `generate --local`, still calculate on this machine with `config/*.js`.

- The address and key are kept in `~/.config/on-duty/credentials.json` (mode 600). `ON_DUTY_URL` and `ON_DUTY_API_KEY` override it, e.g. in CI. The key is only sent over `https://` (or to `localhost`).
- Keys are created, listed and revoked on the website (`GET/POST /api/keys`, `DELETE /api/keys/:id`; at most 5 per person). Only a SHA-256 of each key is stored (Firestore collection `apiKeys`, closed to browsers like the others).
- A key acts as its owner on everything except managing keys, erasing the account and granting credits (403 `login-required`): those need the website's log-in, so a leaked key can always be revoked and cannot do lasting harm.
- Keys exist only in the multi-user mode (`FIREBASE_PROJECT_ID`); the local server has no log-in and no keys.

## REST API

Start the API server:

```bash
yarn api
```

By default it listens on `http://127.0.0.1:3000`. You can change that with `HOST` and `PORT`:

```bash
HOST=0.0.0.0 PORT=3001 yarn api
```

Available endpoints:

- `GET /health` returns a basic health check.
- `GET /api/doctors` returns the configured doctors.
- `GET /api/schedules?month=YYYY-MM` generates a schedule for the requested month.
- `POST /api/schedules` with JSON body `{ "month": "YYYY-MM" }` generates a schedule for the requested month.
- `POST /api/schedule-jobs` with JSON body `{ "month": "YYYY-MM" }` starts an async generation job.
- `GET /api/schedule-jobs/:id` returns progress and, when ready, the generated schedule.
- `POST /api/schedule-jobs/:id/cancel` stops a running job and returns the best schedule found so far when one is available.
- `GET /api/config` returns the editable configuration used to populate the frontend.
- `PUT /api/config` saves doctors, date preferences, offsets and algorithm weights back to `config/*.js`.

The schedule response includes a machine-readable `schedule` array and a plain-text `report`, so a webapp can render either format.

## Webapp

Start the API and open `http://127.0.0.1:3000` in a browser:

```bash
yarn api
```

The interface is in English unless the browser is set to Spanish; `?lang=es` (or `?lang=en`) in the address chooses the language, and it is remembered (the language selector in the settings menu changes it later). It combines with `?invite=` on the same link.

In the calendar, a duty that breaks a constraint is ringed: red if it breaks a hard constraint, yellow if it only breaks soft ones. Hovering it shows a tooltip (red or yellow to match) with each constraint and why. A duty on a day that another doctor asked for, and both duties of a back-to-back pair, count as breaking the soft criterion. The balance criteria (totals, weekends) are about the whole schedule, so they are not pointed at any duty. Each duty in the `schedule` of a result carries `violations: [{key, hard}]`.

You can also open `web/index.html` directly. The frontend uses Tailwind through the browser CDN and calls `http://127.0.0.1:3000` by default when opened as a local file.

## Running it as a service for several users

By default the server is the local, single-user one described above: no log-in, and the configuration is `config/*.js`. It refuses to listen on anything but the local machine.

To serve several users, give it a Firebase project (the one of the webapp's Google log-in):

```bash
FIREBASE_PROJECT_ID=doctorplan-9fb88 \
ALLOWED_ORIGINS=https://on-duty.example.com \
HOST=0.0.0.0 PORT=8080 yarn api
```

- Every `/api/*` request needs `Authorization: Bearer <Firebase ID token>` (or a personal API key, `od_...`, see above); the server verifies it (signature, issuer, audience, expiry) and answers 401 otherwise. `/health` and the web page stay public.
- Each user's configuration is kept apart, in the Firestore collection `userConfigs` (one document per user id). A user who never saved anything gets the example data of `config/*.js`. The server needs Firestore access: on a Google Cloud machine it uses the machine's own credentials; elsewhere set `GOOGLE_APPLICATION_CREDENTIALS`.
- **Close that collection to browsers** in the Firestore security rules (only the server writes it): `match /userConfigs/{doc} { allow read, write: if false; }`.
- Each calculation runs in its own process with the requesting user's configuration; jobs can only be read or cancelled by the user who started them.
- `ALLOWED_ORIGINS` lists the origins allowed to call the API from a browser; no origin is allowed until it is set.
- `PAYMENTS_ENABLED=true` (also `1`, `yes`, `on`) turns the payments on. Anything else, or unset, leaves the service completely free: no credits are kept, charged or shown (no balance, price or top-up in the webapp; `GET /api/quote` answers `enabled: false`, price 0).
- The author's page (`/story`, also `/historia`; public, in English and Spanish) has a message form: `POST /api/contact`, no log-in, at most 5 messages per address and hour, 4000 characters, a field no person sees to catch robots, and a captcha with no third party (shared with Set Square): an image of five distorted characters that this server draws and the person types (`GET /api/captcha`; each image can be tried once, expires after 10 minutes and is given at a limited rate per address; `CAPTCHA_SECRET` signs them). Each message is kept in the Firestore collection `contactMessages` (closed to browsers; the sender's address is not kept) and emailed through Resend if `RESEND_API_KEY`, `CONTACT_FROM` and `CONTACT_TO` are set (see `docs/deploy.md`). Without the form (local use) the page offers the author's email.
- While `beta = true` in `config/pricing.js`, the webapp shows the estimated price crossed out with "Free during the beta".

### Registration by invitation

In the service (with `FIREBASE_PROJECT_ID`) only registered members can use it; anyone else who logs in gets `403` with `code: "not-registered"`, and the webapp shows only a login and registration screen.

- To register you need an **invitation**: a token (`inv_...`, shown once when it is created; only its hash is kept) for one person, valid once and for 14 days. The link `https://<service>/?invite=<token>` opens the registration with the token filled in (the token is kept while the person logs in with Google or an email link, and joins automatically afterwards).
- **Who invites:** the administrators (`ADMIN_UIDS`) without limit, in the "Invitations" panel of the settings menu. An administrator can also give each member a quota of invitations (the panel lists the members and their quota), or make an invitation carry a quota for the person who redeems it. Revoking an unused invitation gives it back.
- People who were already using the service before this (they have saved data, API keys or credits) become members on their first visit, without an invitation. Administrators are members always.
- REST: `GET /api/me`, `POST /api/register {token}`, `POST /api/invitations/check {token}` (public), `GET|POST /api/invitations`, `DELETE /api/invitations/:id`, `GET /api/admin/members`, `PUT /api/admin/members/:uid {inviteQuota}` (administrators). API keys cannot register, invite or change quotas (403 `login-required`).
- The landing (login and registration) is a centred card over the photo, with the mark, the name and a pulse line: first the invitation code ("Entry by invitation only"; "I already have an account" skips it, "Request an invitation" writes an email to the owner), then Google or an email link. `GET /api/public-config` gives it the version for its badge.
- The whole page (the login screen, the app and the author's page) has a blurred photo of a hospital bed with a nurse as its background (`web/vendor/hospital.jpg`, "Medical Care and Compassion in a Hospital Bed" by NUSF (Nova Ukraine), [CC0](https://commons.wikimedia.org/wiki/File:Medical_Care_and_Compassion_in_a_Hospital_Bed_provided_by_Nova_Ukraine.jpg), Wikimedia Commons; no credit is required).
- `firestore.rules` lets only members use their own folder (history and preferences), so publish the rules together with this version.

Not done yet: limits on how much CPU a user can ask for (population size, generations, jobs at once).

## Running tests

```bash
yarn test                        # everything: first all but the browser tests, in parallel, then those alone
yarn test:browser                # only the webapp in a real Chromium (skipped where there is none)
yarn test test/cli.test.js       # arguments go straight to Jest
```

The browser tests wait on timers and a real browser, so they run on their own: beside the CPU-heavy suites, on a machine short of memory, they used to time out at random.

## Configuration

In the `config` directory you have several JS files. Example data is provided in all of them.

### General algorithm configuration (algorithm.js)

_On-duty_ uses the [Genetical](https://github.com/juanramirez/genetical) library. The algorithm parameters are documented in the [Genetical library documentation](https://github.com/rubenjgarcia/genetical#usage). The default values work well in general, but can be adjusted for your specific case.

The `evaluatorWeights` object controls how much each scheduling criterion influences the final score. Each evaluator returns a value between 0 and 1, and the weights define their relative importance. See the comments in `algorithm.js` for a full explanation of each evaluator and its weight tier.

### Doctor configuration (doctors.js)

An array of doctors for the service. Each doctor has the following fields:

#### id
An internal string identifier for the doctor. Does not need to be human-readable.

#### name
The human-readable full name of the doctor.

#### notAvailableWeekdays
An optional array of workdays (Mon–Fri) on which the doctor cannot be on-duty. Useful, for example, to exclude the workday before the doctor's regular consultation day.

#### backToBackTolerance
We call _back-to-back_ two on-duty days with one day off or less in between (for instance, Wednesday and Friday, or Tuesday and Wednesday). Back-to-back duties are demanding, but sometimes needed to satisfy other constraints. This optional float ranges from `0` (no tolerance for back-to-back duties) to `1` (high tolerance, which is the default).

### Dates configuration (dates.js)

This is typically the only file you need to update each month. All dates use **DD/MM/YYYY** format. It exports the following objects, all keyed by doctor id:

#### notAvailableDates
Dates that the algorithm will **never** assign to that doctor (e.g. force majeure: illness, a wedding, an unavoidable commitment).

#### desiredDutyDates
Dates that the algorithm will **try to assign** to that doctor.

#### desiredFreeDates
Dates that the algorithm will **try to keep free** for that doctor (e.g. a birthday or a personal preference). Unlike `notAvailableDates`, these are soft preferences and may be overridden if needed.

### Weekday constraints configuration (weekdays.js)

Defines which pairs of days are considered consecutive for scheduling purposes (e.g. Friday and Saturday), and which days count as weekend days. This usually does not need to be changed.

### Duty day offsets configuration (offsets.js)

Allows adjusting the expected number of duty days for specific doctors. A positive offset means the algorithm will aim to assign that doctor slightly more duties than the average. Useful to account for part-time arrangements or historical imbalances.
