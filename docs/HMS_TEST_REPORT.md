# HMS test report

Run on 2 January 2027, in a development container, on the branch that adds this file.

## Result

| Suite | Tests | Failed |
|---|---|---|
| All SCAN2PLATE unit and API tests (111 files) | 1,359 | 0 |
| of which hospital (16 files) | 137 | 0 |
| Firestore rules, on the Firestore emulator | 81 | 0 |
| Release check (`npm run predeploy`) | passed | |
| Hospital screens in headless Chromium (6 scripted checks, simulated server) | no page errors | |

**What this does not show.** The API tests run the real server code against a simulated database held in memory. No hospital screen has yet been used against the live Firebase project, and no real payment has been made for a hospital. See "Not tested".

## Hospital tests by file

| File | Tests | Covers |
|---|---|---|
| `hospital-security` | 16 | every route: login, hospital isolation, a role table, expired subscription; ids, erase, export, notes, audit log |
| `hospital-roles` | 8 | roles and what they allow |
| `hospital-api` | 19 | registration, consent, search, queue, receipts, export, erase |
| `hospital-clinical`, `hospital-consult-core` | 12 | notes, revisions, prescriptions, doctor limits |
| `hospital-ipd`, `hospital-ipd-core` | 28 | beds, admission, transfer, discharge, calculations |
| `hospital-billing` | 10 | bed days, charges, reversals, refunds |
| `hospital-pharmacy` | 10 | stock, earliest expiry first, controlled drugs |
| `hospital-investigations` | 9 | orders, results, corrections, outside laboratory |
| `hospital-nursing-er-ot` | 7 | observations, emergency, theatre |
| `hospital-reports-staff` | 5 | reports, staff, attendance |
| `hospital-onboarding` | 5 | setup and activation |
| `hospital-core`, `hospital-demo`, `hms-ops` | 8 | fee rules, demo hospital, backup and uptime workflows |

## The access test

`hospital-security` holds a hand-written table of all 75 routes and the roles allowed on each. Against the running server it checks, for every route:

- signed out: 401;
- a stranger, a doctor of another hospital, and a removed staff member: 404;
- the same route on a laboratory business: 404;
- a Super Admin: 404;
- each of the seven hospital roles and the owner: allowed or 403, exactly as the table says;
- an expired subscription: 402, with the data still there after renewal.

Adding a route without adding it to the table fails the test.

## Not tested

| Gap | How to close it |
|---|---|
| Live Firestore: indexes, speed, and **two people taking the same bed, token or receipt number at once**. The simulated database cannot prove the last one | Staging hospital, two devices |
| A real Razorpay payment activating a hospital. Tests set the paid state directly | One test-mode payment on staging |
| Real printers and paper sizes | Print each document once |
| Phones, tablets and browsers other than Chromium | Try on the devices the hospital owns |
| Many users at once, and the rate limit | Load test on staging |
| Restoring a backup | Drill in `HMS_BACKUP_RECOVERY.md` |
| Independent penetration test | Before real patients |
| Use by real hospital staff | Pilot with fictional patients first |

## Running the tests

```bash
npm test
```

```bash
npm run test:rules
```

Two things to know. `npm test` forces each file to exit, which can cut its printed total short; failures are still reported. To count exactly, run each file with `node --test-force-exit <file>`. Files running side by side pick random ports, so once in a while two pick the same one and that file fails; run it again by itself to tell this from a real fault.
