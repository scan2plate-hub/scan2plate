# Release runbook (PRs #36 to #53)

For the step-by-step merge order and checklist, see `docs/MERGE_GUIDE.md`.

Written for the person doing the deploy. Nothing in this repository deploys by
itself: the CI workflow only tests. **None of the new applications has been run
against real Firebase yet; this runbook is how to do that safely.**

## 0. What is being released
PRs #36 → #53, stacked: security hardening, order lookups, platform foundation
(multi-business accounts, ₹499 per business, inclusive of GST), new website, the industry apps
(pharmacy, retail, salon, gym, school, photography, hospital, laboratory front office), the Super Admin
console, the Bridge, GST tax invoices for subscription payments, and the corrected old-dashboard prices. Every new industry app is **`launched: false`** in
`public/js/products-catalog.js`: the public site shows them as "coming soon" and
ordinary accounts cannot create them. Existing restaurant, hotel and lab
behaviour is unchanged.

## 1. Before you merge
- [ ] CI is green on the top PR (it runs the backend tests, the rules tests on the emulator, the SEO gates, a "generated files are committed" check and the backend audit).
- [ ] **Back up Firestore.** Nothing in this release deletes or rewrites existing documents, but take the export anyway:
  ```bash
  gcloud firestore export gs://<your-backup-bucket>/pre-release-$(date +%Y%m%d) --project scan2serve-23bf6
  ```
  (needs a Cloud Storage bucket and `gcloud` login; this environment has neither.)
- [ ] Note the current Render deploy and the current Firebase Hosting release so you can return to them (see section 4).
- [ ] Backend environment on Render: nothing new is required. Still open from the audit: set `CORS_STRICT=true` with `CORS_ORIGINS` (website origins plus the desktop/Android app origins) once those are confirmed; rotate the Twilio token if it was ever committed.

## 2. Merge order
Merge bottom-up so each PR retargets cleanly: #36, #37, … #61. GitHub retargets the next PR onto `main` only if "delete branch on merge" is on, so check each base. Alternatively retarget the top PR of the stack to `main` and merge once: it contains everything below it (see `MERGE_GUIDE.md`). Do not squash a lower PR in a way that hides history the next one needs; use "Create a merge commit" for the stack.

## 3. Deploy order (this order matters)
1. **Backend (Render).** Deploy first. It adds routes only; old clients keep working. Run the smoke script (section 5) immediately.
2. **Firestore rules** (Actions → *Deploy Firestore rules*, leave "also hosting" off). The new rules only add `match` blocks for new collections and close `platformSettings`, `bridgePairings`, `bridgeSecrets`, `bridgeDevicesIndex`, `invoiceQueue`, `subscriptionInvoices`, `invoiceCounters`. Existing paths are untouched. If you deploy rules before the backend, the apps would read collections the backend has not populated yet: harmless, but do it in this order anyway.
3. **Indexes**: `firebase deploy --only firestore:indexes` if `firestore.indexes.json` changed in the stack. Queries added in Phases 4–6 are single-field or equality-only, but this has **not** been proven on real Firestore: if any screen shows a "needs an index" error, the error contains a link that creates it.
4. **Website** (Actions → *Deploy Firestore rules* with "also hosting", or your normal hosting path). Run `npm run predeploy` locally first if you changed anything after CI.
5. **Desktop / Android apps.** The desktop sync already uses the restaurant-scoped query the new rules require (proved against the emulator in the rules tests), and since this release a refused or failed "already uploaded?" check stops the sync instead of re-uploading bills (no duplicates). The desktop app needs a rebuild to pick that up. The shipped Flutter apps sync through `/api/v1` (Admin SDK, not Firestore rules) and are unaffected; the Capacitor and Electron shells load the live site. None of this has been tested on a device. Keep the old backend routes.

## 4. Rollback
| Layer | How | Data impact |
|---|---|---|
| Backend | Render → service → *Deploys* → pick the previous deploy → *Rollback* | None. New routes disappear; new collections stay but are unused |
| Rules | Firebase console → Firestore → Rules → *History* → publish the earlier version, or re-run the deploy workflow from the previous commit | None |
| Website | Firebase console → Hosting → release history → *Rollback*, or redeploy the previous commit | None |
| Data | Only if something wrote bad data: `gcloud firestore import gs://<bucket>/pre-release-…` (imports **overwrite** documents with the same path, so restore into a scratch project first and copy back what you need) | Destructive; last resort |
New documents created by the new apps live in new collections (`pharmacy_*`, `retail_*`, `bridge_*`, `memberships`, `platformSettings`, …), so rolling code back never corrupts old restaurant data.

## 5. After deploying: smoke test (read-only)
```bash
BACKEND_URL=https://scan2plate.onrender.com node scripts/staging-smoke.mjs
```
Expect everything PASS except **CORS**, which fails until `CORS_STRICT=true` is set (or run with `ALLOW_OPEN_CORS=1` to accept that knowingly). With a short-lived Firebase ID token of an owner, add the signed-in checks:
```bash
ID_TOKEN=<token> BUSINESS_ID=<id> BACKEND_URL=https://scan2plate.onrender.com node scripts/staging-smoke.mjs
```
Paste the token in your shell for one run; never save it in a file or commit it.

## 6. Then run the per-product staging checklists, in this order
1. `docs/SUPER_ADMIN.md` (sign in as the real super admin, suspend/reactivate a throwaway business, edit a company detail).
2. `docs/PLATFORM.md` (create a second business, check each business has its own ₹499 subscription).
3. Enable staging for one product at a time from the Super Admin console, create a staging business and run that product's checklist: `PHARMACY.md`, `RETAIL.md`, `SALON.md`, `GYM.md`, `SCHOOL.md`, `PHOTOGRAPHY.md`, `HOSPITAL.md`, `LABORATORY.md`.
4. `docs/BRIDGE.md` with a real printer (record model and result).
Only when a checklist passes should anyone change that product to `launched: true` (a one-line catalogue edit plus `npm run predeploy`).

## 7. Known risks and open items
| Item | Status |
|---|---|
| Industry apps against real Firebase | **Untested.** In-memory tests cannot prove transaction concurrency (e.g. two cashiers selling the last strip of a medicine) |
| Backend dependencies | High-severity advisories fixed in this PR. 8 moderate remain, all one `uuid` issue inside `firebase-admin`; fixing needs a major upgrade (14.x) that should be tried on staging, not blind. `npm audit` is in CI at `--audit-level=high` |
| Open CORS | Still the default until `CORS_STRICT=true` |
| Secrets | A scan of tracked files found no keys or tokens. The Twilio token rotation and a scan of **git history** (not just current files) are still your action |
| Hospital | Front office only. No clinical data. Patient data is API-only, role-limited and audited, with consent, export and erase (`docs/HOSPITAL.md`); retention, data region and legal sign-off are still yours before real patients |
| Bridge | Software tested against a simulated printer only |
| Laboratory: the platform has a front office only (no results/reports). Patient data is API-only, role-limited and audited, with consent, export and erase; retention, region and legal sign-off are still yours. KhunTest Labs is a separate system and is **not** migrated. Hotel launch, pre-order removal, hosting consolidation, screenshots | **Waiting on your answers**; none is started |
| GST invoices | **Off until a super admin saves the SAC code and GST rate.** Not tested against real Razorpay. No credit notes, e-invoicing or GSTR-1 export (`docs/INVOICES.md`) |
| Old Super Admin dashboard | Prices fixed (#53): it now uses the plan catalogue, else the real ₹499. Its "company settings" are still browser-local; use the new console |
| Rate limits | In-memory per server process |
| Test flake | Diagnosed and fixed (see below) |

### The test flake
Occasional instant `fetch failed` in one test file was caused by test servers
randomly choosing a port that `fetch` refuses (6666, 6000, 5060, … the WHATWG
"bad ports" list). Tests now use `test/stubs/test-port.mjs`, and a test fails if a
file picks its own port again.

## Existing data: hospital and laboratory patients (privacy change)
Hospital patients, visits, receipts and tokens now live under `hospitalData/{businessId}/` instead of `restaurants/{id}/hospital_*`. Hospital is not launched, so there should be none, but if a staging hospital already holds data it will not appear on the new screens. Nothing is deleted. Copy it with a one-off Admin script if you need it (the document ids are unchanged), then delete the old collections yourself. **Deploy the backend before the rules**, and the rules before the pages.
The laboratory moved the same way: patients, orders and bills now live under `labData/{businessId}/` instead of `restaurants/{id}/lab_*`. Same deploy order (backend, rules, pages); same one-off copy if a staging lab already holds data.

## Website publishing (GitHub Pages)
The pages live in `public/`, and the site's links are absolute (`/products`, `/pricing`, `/js/...`). `scripts/assemble-site.mjs` builds the folder that is published: `public/` at the root, the same files again under `/public/` (old links and QR codes keep working), `app/` and `CNAME`. The *Deploy Jekyll with GitHub Pages* workflow runs it on every push to `main`.

**One setting only you can change:** GitHub, Settings, Pages, **Source: GitHub Actions**. If it still says "Deploy from a branch", GitHub's own build also publishes the repository root after the workflow and overwrites it (that is the `pages build and deployment` run), and `/products` and `/pricing` keep returning 404.


## Render backend settings (required)

The backend imports shared code from the repo's `public/js/` folder (for example `backend/access.js` imports
`../public/js/rbac.js`). If Render's Root Directory is `backend`, that folder is missing and the service crashes at
start-up with `ERR_MODULE_NOT_FOUND`. This happened on the home-page release and the service had to be rolled back.

Set these under the `scan2plate` service, Settings, Build & Deploy:

| Setting | Value |
|---|---|
| Root Directory | *(blank)* |
| Build Command | `cd backend && npm install` |
| Start Command | `node backend/server.js` |

Environment variables are set in the Render dashboard and are not affected.

If a deploy goes red: Events, then Rollback on the last green deploy, then read the failed deploy's Logs.

Check after each deploy: Super Admin login, one Restaurant order, and the demo form
(`POST /api/leads` returns `{"success":true}`; delete the test document from the `leads` collection).

### Publishing after a merge
With the Pages source on "Deploy from a branch", GitHub also runs `pages build and deployment` on each push and it
overwrites the site with the raw repo root. The workflow therefore also runs after that run finishes
(`workflow_run`), so the assembled site is the last one published. The permanent fix is Settings, Pages, Source:
"GitHub Actions". If the live site ever shows 404 for /products or /pricing, run the workflow manually.


## Firestore indexes are deployed separately
`Deploy Firestore rules` deploys rules (and, with a tick, the website). It deploys **indexes only when you tick "Also deploy Firestore indexes"**. The legacy staff lookup in `GET /api/platform/me/businesses` needs the collection-group index on `users.uid` (in `firestore.indexes.json`, `fieldOverrides`). Without it Firestore refuses that query. The route now skips it with a log line (`platform legacy staff lookup skipped`) instead of failing the whole list, but staff who exist only as old `restaurants/{id}/users` records are not found until the index is deployed. Run the workflow once with *Also deploy Firestore indexes* ticked, wait for the index to finish building (Firebase console, Firestore, Indexes), then retry.
