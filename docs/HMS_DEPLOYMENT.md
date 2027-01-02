# HMS deployment

The hospital product is part of the existing SCAN2PLATE deployment: the static site on GitHub Pages, the Node backend on Render (`https://scan2plate.onrender.com`), and Firebase project `scan2serve-23bf6`. There is no separate hospital server.

## What a release needs

1. **Backend (Render).** Merging to `main` auto-deploys. New hospital routes answer 401 without a login once live (404 means an old build is running). The uptime workflow checks this every 15 minutes.
2. **Firestore rules.** The hospital data paths (`hospitalData/…`) are closed to browsers; the rules tests assert it for every collection (`npm run test:rules`). Rules reach production only through the "Deploy Firestore rules" workflow (needs the `FIREBASE_SERVICE_ACCOUNT` secret). Until that is deployed, the rules in force are whatever was deployed last; the backend still works because it uses the Admin SDK and ignores rules.
3. **Indexes.** Every query in the hospital routes is single-field, a range on one field, or equalities on several fields (`in` included), none of which needs a composite index in Firestore. This has **not** been proven on a live database. If a screen reports "the query requires an index", the error contains a link that creates it.
4. **Website.** The "Jekyll GH Pages" workflow publishes `public/`. After a merge, re-run it if the live pages show 404 (a known race when two merges land close together).

## Environment variables (names only; values live in Render, never in the repository)

`FIREBASE_SERVICE_ACCOUNT`, `FIREBASE_STORAGE_BUCKET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, plus the existing CORS settings. The hospital module adds none of its own. `/api/health` reports booleans only.

## Turning the hospital product on

Hospital is `launched: false` in `public/js/products-catalog.js`, so the public card reads "Coming soon" and ordinary accounts cannot create one.
* **Staging (Super Admin):** Platform console → Products & staging → tick Staging for Hospital Management → Categories → Demo account. The demo creates eight fictional logins, shown once.
* **Launch** (separate, deliberate change, not done): flip `launched` to `true` only after the checklist below.

## Launch checklist (nothing here is ticked)

- [ ] Backups set up and a restore drill completed (`HMS_BACKUP_RECOVERY.md`).
- [ ] Firestore rules deployed and the rules tests green against the deployed version.
- [ ] A staging hospital exercised end to end on the live Firebase project by people who did not build it: register, bill, consult, prescribe, admit, order a test, dispense, discharge, run a report, with each role.
- [ ] Hospital registration and payment: built and tested with a simulated payment state; still to do is one real Razorpay test-mode payment on a staging hospital.
- [ ] Independent security test, and the open points in `HMS_SECURITY.md` closed or accepted.
- [ ] Privacy notice, terms and retention period written and reviewed by a lawyer; staff trained on consent wording.
- [ ] Decisions taken: hospital price tiers, document storage, data retention, behaviour after subscription expiry.
- [ ] Formulas or clinical content, if any are ever added, validated by a qualified person (none are used today).

## Rolling back

Render: redeploy the previous deploy from the dashboard. Website: re-run the Pages workflow on the previous commit. Data changes are additive; a rollback leaves new collections in place, unused.

## Smoke check after a deploy

```bash
curl -s https://scan2plate.onrender.com/api/health
curl -s -o /dev/null -w "%{http_code}\n" https://scan2plate.onrender.com/api/hospital/x/staff   # expect 401
```
Then sign in to a demo hospital as the owner and open Reports, Beds & IPD and Pharmacy.
