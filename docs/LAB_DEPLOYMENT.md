# Laboratory: staging, deployment and rollback

For the KhunTest integration phases (A to H) start with `docs/LAB_INTEGRATION_RUNBOOK.md`. Applies to the laboratory product (`docs/LABORATORY.md`). The laboratory is marked **not launched** in the product registry, so deploying it affects no customer until you flip that flag. Read `docs/RELEASE.md` first; this page adds what is specific to the laboratory.

## 0. What has and has not been proven
Proven here, by automated tests against the real backend code with an in-memory Firebase stub and the rules emulator: permissions, tenant isolation, plan states, reports and QR checks, Super Admin counts-only usage, the seed script, and the screens at phone width.

**Not proven, because it needs your accounts:** the live Render backend (the one running now is an older build without the laboratory routes, and an earlier new build returned 401 after login; see `docs/RELEASE.md`), real Firebase Auth tokens, real Firestore indexes and latency, Razorpay (test or live), printing on real printers, and any hardware. Do not call the product launched until section 5 is done on a staging project.

## 1. Staging project
Use a **separate** Firebase project (for example `scan2plate-staging`), never production. Give the backend a staging Render service pointing at it (`FIREBASE_SERVICE_ACCOUNT` of the staging project, Razorpay **test** keys). Point a copy of the site at the staging backend only for testing; do not change production pages.

## 2. Seed three fictional laboratories
```bash
GOOGLE_APPLICATION_CREDENTIALS=/path/outside/the/repo/staging-service-account.json \
  node scripts/lab-staging-seed.mjs --project <staging-project-id> --confirm-staging
```
- Refuses the production project, refuses without `--confirm-staging`, and refuses a service-account file from another project.
- Creates three fictional labs, each in a different state, with an owner, front desk, technician, pathologist and lab manager each (15 sign-ins on `@example.com`, which cannot receive mail):

| Lab | State to test |
|---|---|
| `STG_LAB_ALPHA` | active, 40 days left |
| `STG_LAB_BRAVO` | plan ended 2 days ago: grace period banner, still working |
| `STG_LAB_CHARLIE` | never paid: locked; start a trial from Super Admin to open it |

- Passwords are generated at run time, printed **once** and stored nowhere (not in the database, not in this repository). Re-running never overwrites a business, sign-in or membership, and never resets a password.
- It creates no patients, orders or reports. Register them through the app, so the real code paths run.
- Delete the 15 users and the three `STG_LAB_*` businesses when testing ends. Super Admin can suspend them meanwhile.

## 3. Deploy order for a laboratory release
1. **Take a Firestore export first** (`gcloud firestore export gs://<bucket>/pre-lab-$(date +%F)`). The laboratory adds data only under `labData/`, `labVerify/` and `counters/lab-*`, but the export makes any rollback decision safe.
2. Deploy the **backend** (Render). New routes only; existing products are untouched. Run `BACKEND_URL=<url> node scripts/staging-smoke.mjs` (read-only), then sign in on staging and check `/api/platform/me/businesses`.
3. Deploy **Firestore rules** (adds closed `labData/` and `labVerify/` blocks).
4. Indexes: the laboratory's queries are single-field or equality-only; confirm on staging that no query asks for an index (the console prints a link if one is missing).
5. Publish the **website**. After each merge, GitHub Pages' legacy build may overwrite the assembled site: re-run the *jekyll-gh-pages* workflow and curl-check `/`, `/products`, `/pricing`, `/lab.html`, `/super-admin-platform.html` (open PR "Pages deploy last" or setting Pages to *GitHub Actions* removes this step).
6. Only after section 5 passes, merge the launch branch `claude/launch-laboratory` (it sets the laboratory to launched in the product registry, changes the home-page sentence that says the laboratory "stores no test results or reports yet" (and its assertion in `test/home-page.test.mjs`), rebuild with `npm run predeploy`, and deploy.

## 4. Rollback
| Layer | How | Data impact |
|---|---|---|
| Website | redeploy the previous commit, or set the product back to not launched | none |
| Backend | Render → *Deploys* → previous deploy → *Rollback* | none: laboratory routes disappear, data stays |
| Rules | Firebase console → Rules → *History* → publish the earlier version | none |
| Data | only if bad data was written: restore the export **into a scratch project** and copy back what is needed (imports overwrite same-path documents) | restore is the only step that changes data |

Rolling back never deletes `labData/`. A laboratory that already issued reports keeps working QR checks as long as the backend with `/api/lab-verify` is deployed; rolling the backend back below that makes printed QR codes stop verifying, so roll back the website first and the backend last, and only if you must.

## 5. Staging checklist (do all of it before launch)
Run as each seeded role on a phone-width screen and a desktop.
1. **Roles:** front desk cannot enter results; technician cannot approve; pathologist can approve; lab manager cannot approve; owner can do all.
2. **Flow:** register a patient (with consent), create an order with a test and a package, collect and receive the sample, enter results, verify, approve, issue the report, print it, scan its QR with a phone, check it opens the verification page with no patient details, revise it, and check the old report shows as superseded.
3. **Billing:** part-pay, pay the due, refund with a reason, run the collection report, check totals against the receipts by hand.
4. **Subscription:** Alpha shows no banner; Bravo shows the grace banner and keeps working; Charlie is locked until Super Admin starts a trial; after the trial ends the lab is read-only and can still open reports and export a patient; suspend and reactivate.
5. **Payments (Razorpay test keys only):** first payment, renewal, annual plan, failed payment, cancelled subscription; after each, check the lab's state. Create the laboratory plan in Super Admin with the prices **you** decide.
6. **Isolation:** sign in as Alpha's owner and try Bravo's ids by hand (expect 404); sign in as Super Admin and confirm no screen shows a patient name.
7. **Performance:** register a few hundred patients and orders (import or script against staging), then time the patient search, work list and dashboard on a mid-range phone on mobile data.
8. **Real hardware:** printers, barcode scanners and any analyser are **not** claimed as supported until you test them.

## 6. Browser smoke test
```bash
npm i -g playwright && npx playwright install chromium   # once
NODE_PATH=$(npm root -g) npm run test:e2e:lab
```
Runs the real backend code against the in-memory stub and checks the laboratory screen in all five plan states at 390 px. It never contacts Firebase, Render or a payment provider.

## Master catalogue (Phase A)
1. Deploy the Firestore rules first (`labMaster/*` and `labMasterImports/*` must be closed before any data is written there). Use the *Deploy Firestore rules* workflow.
2. Redeploy the backend (new routes under `/api/superadmin/lab-master` and `/api/lab/:id/prices` and `/master`).
3. Super Admin → Master catalogue → choose the file → **Check file** → read the counts → Import. Keep the file and the saved report.
4. In a demo laboratory: Price list → *Add tests from master*, change one price, place an order, check the bill, check the price history.
5. Rollback: the master import never deletes. To undo a bad import, import the previous export (it restores definitions; earlier versions are in `labMaster/{code}/revisions`). A laboratory's own prices are never changed by the master.

## Formula registry (Phase B)
1. Deploy the Firestore rules first (`labFormulas/*` is closed to every browser), then redeploy the backend.
2. Super Admin → Formulas → choose the formulas file → **Check file** → read the counts → Import. Every imported formula is `source_verified`, not validated.
3. A qualified person reviews each formula and its worked examples; Super Admin presses **Mark validated** and enters that person's name. Do this only for formulas you intend to use.
4. **Apply to master tests** on a validated version: read the dry-run list (applied, already current, skipped and why), confirm. Then in a demo laboratory: Price list → *Update definitions from master*, enter sample values for a test with a calculated parameter and check the calculated result and its flag.
5. Rollback: retire the version (it can no longer be applied). Tests it was applied to keep their formula; revert one by applying an earlier validated version with *replace* ticked, or restore the earlier master definition from `labMaster/{code}/revisions`. Laboratories that already synced keep the formula until they sync again.

## Report layouts (Phase C)
No rules or index change. Redeploy the backend (it stores the layout with each issued report and uses the report number prefix), then in a demo laboratory: Report design → choose a layout and paper → *Preview with sample data* → Save → issue a report for a test order → open it and print or save as PDF at the chosen paper size. Switch layout in the report bar to compare. Rollback: choose the *Scan2Plate standard* layout; nothing stored is affected.

## Master data and usage (Phase E)
No rules or index change. Redeploy the backend. Then, signed in as Super Admin: *Lab usage* lists your laboratories (check the numbers against what you know); in *Master catalogue* open *Parameter library* and tick *Mixed units only* to review inconsistent units; edit one test in a demo setup (change note required), then in a demo lab press *Update definitions from master* and confirm the change arrives. Rollback of a master edit: edit it back (a new version), or restore the earlier definition from `labMaster/{code}/revisions/{n}`.

## Doctors, expenses and the day book (Phase F)
No rules or index change (the new collections sit under `labData`, already closed). Redeploy the backend. Then in a demo lab: Doctors → add one → New order shows it in *Referring doctor* → register an order → Doctors → *Orders by referring doctor*; Expenses → record a cash expense → Collection → the Day book shows expenses and cash in hand; cancel the expense (as manager) and confirm it stays listed as cancelled and the totals drop it. Rollback: nothing destructive was added; the new tabs can simply be left unused.
