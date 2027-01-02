# HMS feature audit (Phase 1)

Source audited: `scan2plate-hub/swatisofttechlabs`, `main` at `f3fa8f2` (one commit in the clone; history not available).
Target: the brief in section 6 (modules A to L) and section 7 (roles).

## How this audit was done, and its limits

Read: the README, `HMS_PLAN.md`, the five phase reports, `docs/`, `package.json`, `render.yaml`, the role matrix, the plan/module list, the Firestore rules structure, the backend entry point, and the file/line inventory of every HMS module.

Run here: the frontend unit tests (1,032 pass, 0 fail), the backend tests (60 pass, 0 fail), and the security-rules tests in the Firestore emulator (134 pass, 1 fail; the one failure is "Site A has zero login links", which needs `npm run build` first, so it is a missing prerequisite and not a rule fault).

**Not done:** I did not open the hospital screens in a browser against a live Firebase project, so "works" below means "has code and passing tests", not "seen working by a person". Phase reports say the screens were added late; the phase reports themselves are out of date (they still say "no screens" although 18 screen files exist), so code and tests were trusted over them.

Classes: **1** fully functional, **2** functional but needs modification, **3** incomplete, **4** missing, **5** unsafe for production as it stands.

## Summary

| | |
|---|---|
| Stack | Static HTML + vanilla ES modules (no build for the app), Firebase Auth + Firestore + Hosting, Node/Express backend (Cloud Functions or Render) |
| Size | about 17,100 lines in 43 HMS files (`frontend/hospital/`, `frontend/core/data/hms/`) plus the lab platform it was built on |
| Tests | 1,032 frontend, 60 backend, 135 rules tests, all green apart from the build prerequisite above |
| Tenancy | path prefix `/labs/{labId}/...` enforced by Firestore rules, browser talks to Firestore directly |
| State | code complete enough to demo; **never deployed to a live customer**: the phase reports say the rules were never deployed (403 on the deploy account) |

## Modules against the brief

| Brief | What exists | Class | Notes |
|---|---|---|---|
| A. Dashboard | `reports-screen.js`, `reports-calc.js`, census/stay/revenue/collection | 2 | Per-tenant by path. No "pharmacy stock alert" or "recent activity" tile confirmed. Loads lists client-side; needs pagination/aggregates before large hospitals |
| B. Patients | `registration-screen.js`, shared `patients` master, UHID via transactional counter, duplicate check, ABHA field | 2 | No patient documents: Cloud Storage was never enabled (images are data URIs, 1 MB limit). Merge-with-verification not confirmed. Search by phone/name/UHID exists |
| C. Doctors | doctors/departments masters, fees, availability | 2 | Doctor login and a doctor-only dashboard are role-based but not confirmed as a dedicated view |
| D. OPD | `opd.js`, `opd-screen.js`: appointments, queue/token, consultation, prescription | 1-2 | Token issue is transactional. Walk-in and booked both modelled. Receipt print present |
| E. IPD | `ipd.js`, `ipd-screen.js`: admission, transfer, discharge, running bill | 1-2 | Admission numbers via counter. Discharge summary print present |
| F. Beds and wards | `beds.js`: wards, rooms, beds, live board | 1-2 | Allocation runs inside a transaction (double allocation prevented). **`maxBeds` is enforced only in the browser** |
| G. Billing | `billing.js`, `calc.js` (784 lines): tariffs, running IPD bill, payments, deposits, partial payment | 2 | GST is configurable per line (not blanket). No CSV/Excel export anywhere. Hospital's own invoice numbering exists; no credit-note flow |
| H. Pharmacy | `pharmacy.js`, `inventory.js`: drug master, batches, expiry, OPD sale, IPD issue; store, indents, POs, GRN | 2 | Expiry and stock alerts modelled. No drug-interaction or allergy check (stated in the phase report) |
| I. Laboratory link | `lab-link.js`: test order writes a row the lab worklist reads; result links to admission and posts the charge | 2 | Designed for a hospital that also owns the lab in the **same tenant**. The SCAN2PLATE Laboratory product is a separate business: cross-business sharing needs a consent design that does not exist yet |
| J. Staff | `hr.js`, `hr-calc.js`, `hr-screen.js`: roster, attendance, leave, payout | 2 | Salary exists as doctor payout and payroll maths; permissions per login exist (`access-screen.js`) |
| K. Reports | census, stay, revenue by department/doctor, discharge mix, collection | 2 | **No PDF or Excel export.** Everything is on-screen or browser print |
| L. Printing | discharge summary, prescription, OPD receipt, letterhead templates | 2 | Browser print only. Hospital logo/letterhead uses the lab branding mechanism |
| Nursing | vitals, MAR, intake/output, handover | 2 | MAR has no dose-schedule generator. No second signature for narcotics |
| Emergency, OT | `emergency.js`, `theatre-screen.js` | 2 | Present with tests |
| MRD, radiology, removals | `mrd*.js`, `radiology*.js`, `removals*.js` | 2 | Extra to the brief |
| PM-JAY / scheme desk | `scheme.js` | 1 | An internal tracker only, by design (no TMS integration, asserted by a test) |
| ABDM | `abdm.js` | 3 | Records an ABHA number and a consent model. **Nothing calls ABDM.** `abdmStatus().integrated` is false. Must not be described as integrated |
| Subscription | plans in Firestore, module feature flags enforced in rules | 2 | Razorpay **one-off orders**, not recurring. No GST invoice for the platform's own billing (SCAN2PLATE already has one) |
| Multi-branch, Hindi UI | done in phase 5 | 2 | Branch scoping is client-side by the report's own admission |
| Patient portal (hospital patient login) | lab patient portal exists; a hospital patient login was not found | 4 | Required by the brief (role 11) |
| Export to PDF/Excel | none | 4 | |
| Audit log | `audit.js` writes per-tenant audit logs | 2 | Needs a check that it holds ids and no patient names |
| Backups, monitoring | none found | 4 | |

## Roles

HMS has: owner, admin, hospital_admin, doctor, nurse, front_desk, billing_exec, pharmacist, medco, store_keeper, mrd_clerk, radiographer, radiologist (plus the lab roles). Against the brief: **accountant** exists only as a lab role, **laboratory technician** likewise, **patient** is lab-only, **hospital owner** is the generic `owner`. Rules enforce roles server-side (good), but the role list differs from SCAN2PLATE's (`owner, admin, manager, cashier, staff`), so the two have to be reconciled.

## Unsafe for production as it stands (class 5)

1. **The rules have never been deployed** and the browser reads and writes patient data directly in Firestore. Correct rules make that safe, but the safety rests entirely on one 1,335-line rules file and on no one ever loosening it.
2. **Patient data is cached in the browser** (IndexedDB persistent cache). On a shared reception PC, a later user of the same browser profile may see cached patient documents until cleared.
3. **Tenant limits that only the browser enforces**: `maxBeds`, `maxUsers` (counts nothing), branch scoping.
4. **Demo seeding and demo data code ship with the app** (`demo-seed.js`, `demo-data.js`); must be excluded from a production hospital tenant.
5. **Images as data URIs** in Firestore documents: a scanned consent form will fail.
6. **No Cloud Storage**, so patient documents cannot be held at all.
7. **No backup or restore plan** for hospital data.

## Bugs and unfinished items recorded by its own authors

No SMS (WhatsApp only); no recurring Razorpay subscription; no drug-interaction check; no MAR schedule generator; no narcotics double-signature; `maxUsers` counts nothing; ABDM not integrated; hospital reports only in English content; the phase reports are stale against the code.
