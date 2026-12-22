# Merge and deploy checklist: PRs #36 to #60

Read `docs/RELEASE.md` for the backup, rollback and risk details. This page is
the order of operations and the checks between steps. Tick the boxes as you go.

**Nothing here has run against real Firebase, Razorpay, a printer or a device.**
Do the staging checks. If a step fails, stop, and use the rollback table in
`RELEASE.md`.

## 0. Decide first: two other open PRs touch the same files

These are not part of the stack and were not written by this work.

| PR | Base | Author | State when checked |
|---|---|---|---|
| #35 "Company website and safer order handling" | `main` | `clipnestmedia-max` | Mergeable on its own. Changes 100+ files, including `firestore.rules`, `backend/server.js`, `backend/public-orders.js`, `public/index.html` and most pages. |
| #7 "Feat/event food prebooking" | `main` | `scan2plate-hub` | Already conflicting with `main`. Changes `backend/server.js`, `public/index.html`, `public/admin-dashboard.html`, `public/js/common.js`. |

The stack below contains its own versions of the website, order lookups and
rules work, so merging #35 or #7 first will almost certainly conflict with it.

- [ ] Decide what to do with #35 and #7 **before** merging anything here: close them, or merge and rebuild the stack on top. Do not merge them in between stack PRs.
- [ ] Confirm that `clipnestmedia-max` is the same owner as SCAN2PLATE PRIVATE LIMITED, or that you want their work in this repository.

## 1. The stack

Every PR is based on the one above it, not on `main`. They go in this order.

| # | PR | Branch (`claude/…`) | What it adds |
|---|---|---|---|
| 1 | #36 | security-hardening-phase1-5 | Rules and backend hardened against cross-tenant access |
| 2 | #37 | order-lookup-endpoints | Public order lookups; public order listing stopped |
| 3 | #38 | phase2-platform-foundation | One owner, many businesses, memberships, branches |
| 4 | #39 | phase3-website | Products, industries, navigation, company details, per-business pricing |
| 5 | #40 | phase4-pharmacy | Pharmacy app |
| 6 | #41 | phase4-retail | Retail app |
| 7 | #42 | phase4-salon | Salon app |
| 8 | #43 | phase4-gym | Gym app |
| 9 | #44 | phase4-school | School app |
| 10 | #45 | phase4-photography | Photography app |
| 11 | #46 | phase4-hospital | Hospital front office |
| 12 | #47 | phase5-super-admin | Super Admin platform console |
| 13 | #48 | phase6-bridge | Print Bridge |
| 14 | #49 | phase7-release | CI, smoke script, runbook, test-flake fix, audit fixes |
| 15 | #50 | phase4-laboratory | Laboratory front office |
| 16 | #51 | gst-inclusive-wording | "Inclusive of GST" wording |
| 17 | #52 | gst-invoice | GST tax invoices for subscription payments |
| 18 | #53 | fix-plan-prices | Old Super Admin dashboard priced from the real ₹499 |
| 19 | #54 | merge-guide | Earlier version of this guide |
| 20 | #55 | remove-preorder | Pre-order feature removed (delivery and takeaway kept) |
| 21 | #56 | desktop-sync-check | Desktop sync stops when the already-uploaded check fails |
| 22 | #57 | hospital-privacy | Hospital patient data API-only, role-limited, audited; consent, export, erase |
| 23 | #58 | lab-privacy | Same for the laboratory |
| 24 | #59 | home-businesses | Home page lists every business with honest status labels |
| 25 | #60 | product-copy | Product page copy matches what each app does |

All new industry apps are `launched: false`. Merging does not make any of them public.
This guide's own update is the PR after #60.

## 2. Before the first merge

- [ ] Section 0 decided.
- [ ] Firestore backup taken (command in `RELEASE.md` section 1).
- [ ] Current Render deploy and the current live website version noted, so you can roll back.
- [ ] CI is green on the **top** PR of the stack (#60, or this guide's PR). CI runs on every branch from #49 up; if the top one is red, do not merge.
- [ ] Read the **breaking changes** below and accept them.
- [ ] Decide how to merge (next section).

### Breaking changes in this release

- **Hospital and laboratory patient data moves** to `hospitalData/{id}/…` and `labData/{id}/…`. Any data created at the old `restaurants/{id}/hospital_*` or `lab_*` paths will not show in the new screens and is not deleted (`RELEASE.md`, "Existing data"). Both apps are not launched, so there should be none.
- **Pre-order is removed.** Existing pre-order records are kept and still display; no new ones can be made.
- **Public order listing is closed** (#36, #37). Anything that listed orders straight from the browser stops working; the lookup endpoints replace it.
- **Desktop app needs a rebuild** to get the sync fix (#56). Android apps are unaffected.

## 3. How to merge: pick one

**Option 1: one step (recommended).** The top PR contains everything below it.
1. Open the top PR (#60, or this guide's PR) and change its base branch to `main`.
2. Wait for CI. Review the combined diff (large: you are reviewing the whole project).
3. Use **Create a merge commit**, not squash. #36 to #59 then show as merged.

One merge, one deploy, one rollback point.

**Option 2: bottom-up, one PR at a time.** Easier to review and bisect; slower.
1. Merge #36 into `main` with **Create a merge commit**.
2. Open #37. If its base is not `main` now, change it to `main`.
3. Wait for CI, merge. Repeat for each PR up to the top.
4. GitHub only retargets automatically if "delete branch on merge" is on. Check the base each time.

Do not squash in either option.

## 4. After merging: deploy in this order

Same as `RELEASE.md` section 3.

1. **Backend (Render) first.** Then run the read-only smoke script:
   ```bash
   BACKEND_URL=https://scan2plate.onrender.com node scripts/staging-smoke.mjs
   ```
   Everything should PASS except CORS (see section 6).
   - [ ] Backend deployed
   - [ ] Smoke script passed
2. **Firestore rules** (Actions, *Deploy Firestore rules*, "also hosting" off).
   - [ ] Rules deployed. Rules go **after** the backend: the new hospital and laboratory screens need the new API first.
3. **Indexes**, only if a screen shows "needs an index": click the link in the error.
4. **Website.** Publishing is by GitHub Pages from the repository root on `main`. Check that the *Deploy Jekyll with GitHub Pages* run finished green.
   - [ ] Website published
   - [ ] `https://scan2plate.com/public/index.html` shows the "One account, many businesses" section with 2 "Available now" and 8 "Coming soon"
   - [ ] `/products`, `/industries`, `/pricing` open
5. **Desktop app**: rebuild and reinstall (desktop-build workflow). Android: nothing to do.
   - [ ] Desktop rebuilt and a bill syncs on a real machine

## 5. Verify on the live site (10 minutes)

- [ ] Restaurant: open a QR menu, place a takeaway and a delivery order (no pre-order option, no table grid).
- [ ] Restaurant admin: no Pre-Orders tab; old orders still listed.
- [ ] Sign in as an owner; create a second business; check it gets its **own** ₹499 subscription.
- [ ] A signed-in stranger cannot see another business's orders.
- [ ] Pricing, home and checkout all say ₹499 per month, GST included.

## 6. Then, in this order

- [ ] **Set the GST invoice settings** (Platform console, Invoices). Get the SAC code and GST rate from your accountant. Until you save, nothing is invoiced; payments wait in a queue and are invoiced in order afterwards.
- [ ] **Make one real test payment** (staging or a ₹499 live payment), then check the invoice number, the 422.88 + 38.06 + 38.06 split, and the customer's view under My Businesses, Tax invoices. Have your accountant look at it.
- [ ] Super Admin console: `docs/SUPER_ADMIN.md`.
- [ ] Platform checks: `docs/PLATFORM.md`.
- [ ] Each industry app on staging, one at a time, using its own checklist: `PHARMACY.md`, `RETAIL.md`, `SALON.md`, `GYM.md`, `SCHOOL.md`, `PHOTOGRAPHY.md`, `HOSPITAL.md`, `LABORATORY.md`.
- [ ] Hospital and laboratory, extra: a signed-in **owner** trying to read `hospitalData/…` or `labData/…` from the browser is refused; search, export and erase work; the audit log shows who looked.
- [ ] Bridge with a real printer: `docs/BRIDGE.md`. Record the printer model and result.

A product is switched to `launched: true` (in `public/js/products-catalog.js`, then `npm run build:products`) only after its checklist passes. That one change also updates the home page card and its product page.

## 7. Your own actions (not code)

- [ ] Set `CORS_STRICT=true` and `CORS_ORIGINS` on Render, once the website and app origins are confirmed.
- [ ] Rotate the Twilio token and scan git **history** for secrets.
- [ ] Send the KhunTest rules fix **privately** to whoever administers that Firebase project. It describes a live vulnerability and must not go in a public PR.
- [ ] Confirm GST treatment, 18% and invoice requirements with your accountant. Credit notes (refunds), e-invoicing and GSTR-1 export are not built.
- [ ] Hospital and laboratory: legal advice on the DPDP Act, retention periods, data region and processor terms before real patient data. Review the consent wording with a lawyer.
- [ ] Decide on hosting: GitHub Pages is what serves the site now; `firebase.json` also describes Firebase Hosting. Pick one.
- [ ] Take real product screenshots; none are on the site.
- [ ] Confirm whether the hotel product is launched (it is marked launched).

## 8. If something goes wrong

Stop. Use the rollback table in `RELEASE.md` section 4: backend (Render rollback), rules (Rules history), website (revert the merge commit on `main`, or Hosting rollback if you use it). New collections stay but are unused, so rolling code back never damages existing restaurant data. A Firestore import is the last resort, and overwrites.

## 9. Known gaps (not fixed by this release)

- Root `node_modules/` is tracked in git (165 files); CI ignores it. Remove it from git when convenient.
- 8 moderate backend advisories need a `firebase-admin`/`uuid` major upgrade.
- The customer-order page records "Pay full amount" as paid without a real payment (pre-existing).
- The legacy admin dashboard's company settings are still browser-local.
- Not tested on any real device or printer; desktop app not rebuilt here.
