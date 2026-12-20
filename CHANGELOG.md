# Changelog

## 0.2.0 (beta)

The service stops being a single-user tool and becomes a small multi-user web service, free during the beta.

### Added
- **Accounts and invitations**: only members can use the service; one joins with an invitation (or the owner's `ADMIN_UIDS`). Log in with Google or an email link.
- **Personal API keys and the command line** (`pulse`, also `pulso` and `on-duty`): calculate on the service, read and write your configuration.
- **Credits** (programmed and switched off): `PAYMENTS_ENABLED=true` turns on credits, reservation and charging. Without it the service is completely free and shows nothing about credits.
- **The author's page** (`/story`) with a contact form: captcha with no third party, kept in Firestore and emailed through Resend when configured.
- **Feasibility check**: the page warns before calculating when the hard constraints cannot be met, and the API answers 422 unless the request says `allowInfeasible`.
- Constraint violations are ringed in the calendar, with a tooltip saying why.
- Stagnation stop as a setting, and the best schedule ever seen is the one returned.
- A "beta / free" badge while nobody is charged.
- Firestore rules that let each member use only their own folder.

### Changed
- The webapp serves its own libraries (Tailwind, Chart.js, Firebase SDK): nothing is asked from CDNs.
- New landing and header, English by default and Spanish for Spanish browsers or `?lang=es`.
- The app is called **On-duty** (it was DoctorPlan before, and briefly Pulse).
- Vendor files are revalidated by the browser (ETag), so a new page never runs with an old stylesheet.

### Fixed
- An API address saved while trying the app locally no longer follows the account to the website.

### Deploying
See `docs/deploy.md` (Fly.io): set `ADMIN_UIDS`, deploy, and publish `firestore.rules` right after.
