# Phase 2: credits, caps and limits (a design to read at leisure)

> **Status (2026-11-29): programmed on the `feat/credits-phase2` branch, not merged or deployed.** Decisions accepted on 2026-11-27.
> Done: price formula and caps on the server (`lib/pricing.js`, `lib/limits.js`), balance and ledger with hold/charge/refund
> (`lib/credits.js`, in-memory and Firestore stores), 402/409/429/400, a 30-minute limit, manual grants for the owner
> (`POST /api/admin/grant`, variable `ADMIN_UIDS`), and the screen (balance, maximum cost, live counter, receipt, "How you are charged",
> "My movements"). Design date: 2026-11-21; revised on 2026-11-22.

## 1. What you have already decided

- Credits that can be topped up; **every run costs credits**.
- While it is a beta: **X free credits and nothing else**, with no struck-through price in credits (revised on 2026-11-22). The final
  balance mechanism is used, so the "I have run out of credits" case is also tested, which a daily cap would never exercise.
- **You pay for what was calculated** (decided on 2026-11-23): if there is a result, you are charged in proportion to the generations done,
  with a minimum of 1 credit, whether the run exhausts the limit, is cancelled or stagnates.
- **You are refunded** if it fails and there is no result at all.
- The minimum is 1 credit and not 0.50, for rounding. A run that fails without a result is not charged (the hold is refunded).

## 2. What a run really costs

Measured today on this computer: **evaluating one schedule takes ~1 ms** (after the performance improvement; before, 5 ms). A reference run
(1000 individuals × 3 islands × 500 generations = 1.5 million evaluations) is ~25 minutes of CPU on one core.
The cost in euros of that on Google Cloud is cents (it has to be **checked against the current price list** of Cloud Run, europe-southwest1;
I am not quoting it from memory), far less than the €3 that the formula asks for that case. There is room, but with two caveats:

1. **The price formula is sublinear** (`price = €3 × complexity^0.4`). The real cost is linear in the work. A huge configuration
   (10× the work) costs 10× the CPU but only 2.5× the price. That is why **caps** are needed (section 5): without them, someone
   could ask for a calculation whose cost exceeds what they pay.
2. The formula lives today **only in the browser** (`estimatePrice` in `web/index.html`): the client could lie. It moves to the server.

## 3. How the credits work

**Unit.** I propose **1 credit = €1** and that the cost of a run be the one given by the current formula. The screen shows the cost
in credits; the figures in euros do not appear in the beta.

**Scale (current formula, medium level, calculated on 2026-11-22).** CPU time at ~1 ms per evaluation, one core:

| Run                                                | Evaluations  | Approx. CPU | Cost in credits |
| -------------------------------------------------- | ------------ | ----------- | --------------- |
| Test (300 ind. × 2 islands × 100 gen., 10 doctors) | 60 thousand  | 1 min       | 0.70            |
| Quick (500 × 2 × 200)                              | 200 thousand | 3 min       | 1.14            |
| Normal (1000 × 3 × 500, 10 doctors, 8 criteria)    | 1.5 million  | 25 min      | 2.55            |
| Reference (same with 12 criteria)                  | 1.5 million  | 25 min      | 3.00            |
| Long (1000 × 3 × 1000, 15 doctors, 31 days)        | 3 million    | 50 min      | 4.39            |
| Large (2000 × 4 × 375, 30 doctors, 12 criteria)    | 3 million    | 50 min      | 6.22            |

The minimum is 1 credit per run (the maximum price held never goes below 1 either: the "test" and "quick" runs cost 1). The screen shows up to two decimals.

**Consistency warning.** The total-work cap of section 5 (3,000,000 evaluations) is ~50 minutes of CPU, and the maximum time
is 30. The "long" and "large" runs would be cut at 30 minutes and charged for what was done. Either the work cap is lowered to
~1,500,000, or the maximum time is raised, or that cut is accepted. **Resolved on 2026-11-27 (decision 7): the cap goes down to 1,500,000.** The "long" and "large" runs of the table above fall outside the cap.

**States of a run.** So that the same balance cannot be spent twice or be left without a refund, the balance moves in
two steps, always inside a Firestore transaction:

1. **Hold** at start: the price is deducted from the balance and recorded in the ledger as "held" (`jobId`).
2. **Settlement** at the end:
   - there is a result (it exhausted the generations, was cancelled or stagnated) → `max(1, price × generations done / generation limit)`
     is charged and **the difference** of the hold is **refunded** (section 3b);
   - it fails, or is cancelled before there is any result → the whole hold is **refunded**.
3. If the server goes down with runs in progress, at start it checks the holds that are older than the maximum time and refunds them
   (there is no result to show, because jobs live in memory).

**Idempotency.** The settlement is identified by `jobId`; running it twice neither charges nor refunds twice.

**3b. Stop on stagnation (already implemented, `c798414`).** The search stops by itself if the best score does not improve by more than
`stagnationEpsilon` (0.0005) in `stagnationGenerations` (50) generations, and only when the hard constraints are met. It is
on by default; with 0 generations it is off. Measured on 2026-11-22 with 12 doctors and a limit of 500 generations:

| | Without early stop | With stop on stagnation |
| --- | --- | --- |
| Generations | 501 | 57 |
| Time (one core) | 28.8 min | 3.5 min |
| Final score | 99.0287 | 99.0282 |

It loses 0.0005 points of the 0.034 at stake (1.5 %) and saves 88 % of the computation. Each result says why it ended
(`stopReason`: `generation-limit`, `stagnation`, `stop-score` or `cancelled`), and that is what the settlement uses.

**Revalidated on 2026-11-25 with the corrected library** (migration between islands no longer breaks elitism): four invented
configurations (6, 12 and 20 doctors, and 12 very constrained ones), 200 generations without stopping and simulating the stop afterwards. With 50
generations and 0.0005 the stop cuts at generations 111 to 142 in three of the cases and does not cut before 200 in the fourth
(it keeps improving); when it cuts, it loses between 0.012 and 0.022 points of schedule quality (between 1 and 2 points out of 100). With 20
generations it cuts too early (it loses up to 0.059) and with 75 it almost never cuts before 200. 50 and 0.0005 are kept. These are
a single run per case and invented data; repeat with real rosters.

**Charging rule: you pay for what you have calculated (decided on 2026-11-23).** It applies to any run with a result, whatever
the reason for stopping (`stagnation`, `cancelled`, time limit or `generation-limit`). `max(1, price × generations done / generation limit)` is charged.
The price is the one from the formula, calculated with the configured generation limit. Examples with the 12-doctor run
(3.04 credits with the 500 generations):

| Run | Generations | Calculation | Charged |
| --- | --- | --- | --- |
| Stagnates early (the measurement) | 57 of 500 | 3.04 × 57 / 500 = 0.35 | **1.00** (the minimum) |
| Stagnates halfway | 250 of 500 | 3.04 × 250 / 500 = 1.52 | **1.52** |
| Cancelled by hand at 10 | 10 of 500 | 3.04 × 10 / 500 = 0.06 | **1.00** (the minimum) |
| Exhausts the limit | 500 of 500 | full price | **3.04** |

With the minimum of 1, almost every run that stagnates early costs 1 credit: the balance moves (with 10 free credits,
between 3 and 10 runs depending on how long they take), whoever finishes sooner is still rewarded and the "I have run out of credits" case
is exercised. The minimum (1 instead of 0.50) is an easy parameter to change.

**Data (Firestore, server only; access rules deny browsers, like `userConfigs`).**

```
credits/{uid}                  { balance, updatedAt }
credits/{uid}/ledger/{jobId}   { type: 'grant' | 'job' | 'refund' | 'topup', amount, status: 'held' | 'charged' | 'refunded', month, createdAt }
```

The ledger is what allows explaining to a person what they were charged, and it is what has to be deleted together with the rest
of their data (it is added to "delete my account").

**Beta credits.** On first use **X credits** are given away (proposal: **10**, that is, about 4 normal runs, or about 9 quick ones.
Enough to try things out calmly and to do the roster of several months, and whoever uses them up gets the "no credits" message).
No real top-up: a "ask for more" button that notifies you, and you grant +5 by hand. How many people ask and when is useful
data for setting the price. It is the spirit of the Tuenti beta invitations: a finite resource that is shared out, not a struck-through
price. (Later, invitations from the waiting list, Phase 3, could carry credits.) **Charging real money is not part of Phase 2**
(it depends on what the adviser and the INSS say; see `docs/preguntas-asesor.es.md` in the WordPress repo).

## 4. What changes in the API

| Call                           | Before                         | After                                                                                                                                                                                  |
| ------------------------------ | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/credits`             | does not exist                 | `{balance, ledger: [latest movements]}`                                                                                                                                                |
| `GET /api/quote?month=YYYY-MM` | does not exist (client computes) | `{price, beta, balance, affordable}` with the **server's formula**                                                                                                                   |
| `POST /api/schedule-jobs`      | starts                         | **402** if the balance is not enough; **409** if that person already has a run in progress; **429** if the server is full; **400** if it exceeds a cap. If all is well, it holds and starts |
| `POST .../cancel`              | cancels                        | same, and settles (charges what was calculated, or refunds if there is no result)                                                                                                      |

The formula moves from `web/index.html` to `lib/pricing.js` (one tested copy); the screen asks the server for the price instead of calculating it.

## 5. Caps and limits (what protects the server)

| What                                                 | Proposal                                             | Reason                                               |
| ---------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------- |
| Simultaneous runs per person                         | **1**                                                | You asked for this; avoids saturating with one account |
| Simultaneous runs on the whole server                | as many as free cores (e.g. 2) and the rest 429      | Each run uses a whole process for minutes            |
| Population per island                                | ≤ 2,000                                              | Memory and time                                      |
| Islands                                              | ≤ 4                                                  | same                                                 |
| Generations                                          | ≤ 1,000                                              | same                                                 |
| Doctors                                              | ≤ 100 (already there)                                | already exists                                       |
| **Total work** (population × islands × generations)  | ≤ 1,500,000 (decided on 2026-11-27)                  | It is the cap that really bounds the cost            |
| Maximum time of a run                                | 30 min, then it is cancelled and what was done is charged (proportional) | No run is left hanging             |
| Runs per person and hour                             | 10                                                   | Avoids bursts                                        |

All the values are proposals: the **total-work cap** is the important one; the rest can be adjusted by looking at real use.

## 6. Changes to the screen

- The balance next to the user name ("Credits: 27").
- Next to the calculate button: "This run costs 2.6 credits". No price in euros or struck through in the beta; the general
  label "Beta: free credits" remains. Today the screen strikes through the price in euros: **this changes** (and with it the browser test).
- Clear messages for 402 ("You have no credits left"), 409 ("You already have a calculation in progress") and 429 ("The service is busy, try again in a few minutes").
- If it is cancelled, a notice of what is charged: "1.52 credits were charged for the 250 generations calculated".

### 6b. The charging rules have to be clear (requirement)

The person must be able to know, **at every moment**, what they will be charged and why. Four places:

1. **Before calculating**, next to the button: "This run costs **at most 3.0 credits**. You pay for what is calculated: if it stops
   earlier (because it does not improve or because you cancel it) you are charged less, with a minimum of 1 credit." The maximum comes from the server
   (`GET /api/quote`), not from the browser.
2. **While it calculates**, a live counter: "You are at 57 of 500 generations: 1.0 credits would be charged if it stopped now." That way
   cancelling is a decision with the cost in view.
3. **When it ends**, a one-line receipt: "1.0 credits were charged: 57 of 500 generations (it stopped because it no longer improved;
   minimum 1). If it had failed without a result, you would not be charged." And the same line in the movements history.
4. **A "How you are charged" page**, linked from the calculate button and from the balance, with the rules in plain language (draft below).

Draft of the page's text:

> **How you are charged**
> - Each run holds its maximum price and, when it ends, **you are only charged for what was calculated**: the price for the share of
>   generations done out of the limit you chose.
> - **Minimum: 1 credit** per run with a result.
> - If the search **stops by itself** because it no longer improves, or **you cancel it**, you pay only for what was calculated. Whatever is not used of the hold
>   is refunded to you.
> - If the run **fails** and there is no result at all, **you are not charged anything**.
> - You can see each charge, with its reason, in "My movements".
> - During the beta the credits are a gift and cannot be bought.

When there is charging with real money, the price and conditions information before paying may have its own legal requirements
(consumer law, VAT, right of withdrawal). It is one more question for the adviser (`docs/preguntas-asesor.es.md` in the WordPress repo); I do not take it as
settled here.

## 7. How it would be tested

- `lib/pricing.js`: formula values equal to today's (so prices are not changed by accident), minimums per level and sublinearity.
- Credits with an in-memory store: hold, charge, refund, no spending twice with two simultaneous requests, settling twice does not duplicate.
- Server: 402, 409, 429, caps (400), a failure without a result refunds, a cancellation with a result charges proportionally (with a minimum of 1), so does a stagnation, another person's job is not visible.
- Browser: visible balance, the maximum and the minimum before calculating, the live counter, the receipt at the end, the "How you are charged" page, error messages.

## 8. Decisions

**Accepted on 2026-11-27**, with this document's proposals:

1. ~~1 credit = €1?~~ **Decided:** yes, 1 credit = €1.
2. ~~How many free credits at the start?~~ **Decided:** 10, and +5 by hand to whoever asks.
3. ~~Total-work cap?~~ **Decided:** **1,500,000** while it is a beta (3,000,000 was proposed before).
4. ~~One run at a time per person, you too?~~ **Decided:** yes, one at a time, with an administrator exception for testing.
5. ~~Maximum time of a run~~ **Decided:** 30 minutes.
6. ~~Who can give credits by hand?~~ **Decided:** only the owner of the service (from the Firebase console or an admin panel).
7. ~~Total-work cap versus maximum time~~ **Decided:** the **cap goes down to 1,500,000** (see the warning in section 3): nobody pays for a calculation that is known to be cut short.
8. ~~Charging rule when it stagnates~~ **Decided (2026-11-23):** proportional to the generations done, minimum 1 credit.
9. ~~Charging cancelled runs~~ **Decided (2026-11-23):** they are charged all the same, in proportion to what was calculated, with a minimum of 1 credit.

Pending: try it on Fly with a real account before merging; review the prices in the tables with the new cap (the "long" and "large" rows of section 3 no longer fit in the 1,500,000 cap).

## 9. What it does NOT include

Card payment, invoices, VAT, automatic top-ups, invitations from the waiting list (Phase 3) and deployment (Phase 4).
