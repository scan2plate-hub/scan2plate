# Merge and deploy guide: PRs #36 to #53

Read `docs/RELEASE.md` for the backup, rollback and risk details. This page is
the order of operations and the checks between steps.

**Nothing here has run against real Firebase or Razorpay.** Do the staging
checks. If a step fails, stop, and use the rollback table in `RELEASE.md`.

## The stack

Every PR is based on the one above it, not on `main`. They must go in this order.

| # | PR | Branch | What it adds |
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
| 17 | #52 | gst-invoice | GST tax invoices |
| 18 | #53 | fix-plan-prices | Old Super Admin dashboard prices |

All new industry apps are `launched: false`. Merging does not make any of them public.

## Before the first merge

- [ ] Firestore backup taken (command in `RELEASE.md` section 1).
- [ ] Current Render deploy and Firebase Hosting release noted, so you can roll back.
- [ ] CI is green on #53 (the top of the stack). CI first runs when #49 is in; if it is not green, do not merge.
- [ ] Decide **how to merge** (next section).

## How to merge: pick one

**Option 1: one step (recommended, fastest).** #53 already contains everything below it.
1. Open #53 and change its base branch from `claude/gst-invoice` to `main`.
2. Wait for CI. Review the combined diff (large: you are reviewing the whole project).
3. Use **Create a merge commit**. Done: #36 to #52 show as merged.

This is one merge, one deploy, one rollback point.

**Option 2: bottom-up, one PR at a time.** Safer to review and to bisect; slower.
1. Merge #36 into `main` with **Create a merge commit** (not squash: the next PR needs the history).
2. Open #37. If its base is not `main` now, change it to `main`.
3. Wait for CI, merge. Repeat for #38 … #53.
4. GitHub only retargets automatically if "delete branch on merge" is on. Check the base each time.

Do not squash in either option.

## After merging: deploy in this order

Same as `RELEASE.md` section 3. Short version:

1. **Backend (Render).** Deploy first. Then run the read-only smoke script:
   ```bash
   BACKEND_URL=https://scan2plate.onrender.com node scripts/staging-smoke.mjs
   ```
   Everything should PASS except CORS (see below).
2. **Firestore rules** (Actions, *Deploy Firestore rules*, "also hosting" off).
3. **Indexes**, only if a screen shows "needs an index": click the link in the error.
4. **Website** (the hosting deploy).
5. Desktop and Android apps are **not** updated by this release.

## Then, in this order

- [ ] **Set the GST invoice settings** (Platform console, Invoices). Get the SAC code and GST rate from your accountant. Until you save, nothing is invoiced; payments wait in a queue and are invoiced in order afterwards.
- [ ] **Make one real test payment** (staging or a ₹499 live payment), then check: the invoice number, the 422.88 + 38.06 + 38.06 split, and the customer's view under My Businesses, Tax invoices. Have your accountant look at it.
- [ ] Super Admin console: `docs/SUPER_ADMIN.md`.
- [ ] Platform checks: `docs/PLATFORM.md` (second business, separate ₹499 subscription).
- [ ] Each industry app on staging, one at a time: `PHARMACY.md`, `RETAIL.md`, `SALON.md`, `GYM.md`, `SCHOOL.md`, `PHOTOGRAPHY.md`, `HOSPITAL.md`, `LABORATORY.md`.
- [ ] Bridge with a real printer: `docs/BRIDGE.md`. Record the printer model and result.

A product is only switched to `launched: true` after its checklist passes.

## Your own actions (not code)

- [ ] Set `CORS_STRICT=true` and `CORS_ORIGINS` on Render, once the website and app origins are confirmed.
- [ ] Rotate the Twilio token and scan git **history** for secrets.
- [ ] Send the KhunTest rules fix **privately** to whoever administers that Firebase project. It describes a live vulnerability and must not go in a public PR.
- [ ] Confirm GST treatment, 18% and invoice requirements with your accountant. Credit notes (refunds) and e-invoicing are not built.
- [ ] Hospital and laboratory: close the privacy gaps in `docs/HOSPITAL.md` before real patient data.

## If something goes wrong

Stop. Use the rollback table in `RELEASE.md` section 4: backend (Render rollback), rules (Rules history), website (Hosting rollback). New collections stay but are unused, so rolling code back never damages existing restaurant data. A Firestore import is the last resort, and overwrites.
