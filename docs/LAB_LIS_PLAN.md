# Laboratory management system: audit and plan

Status: **plan only. No code has been written for this yet.** Read with `docs/LABORATORY.md` (what exists today).

## 1. What exists today (audited)
| Area | Today |
|---|---|
| Product | `laboratory` business type, `launched: false`. A **front office**: patients, test catalogue (name, code, price, sample type, fasting, report time, GST), orders, bills, part-payments, sample number, order status, cancel with refund warning. |
| Data | Patients, orders, bills under `labData/{businessId}/...`. Firestore rules deny every browser; only the backend (Admin SDK) reads and writes. Catalogue and counters under `restaurants/{businessId}/...`. |
| API | `/api/lab/:businessId`, 15 routes in `backend/lab.js`: token, then `resolveAccess` (business, role), then permission, then subscription lock. Reads audited by id only. Consent, export, erase. |
| Tests | 23 API tests plus core and rules tests. |
| Tenancy | One business = one lab. Isolation by `resolveAccess` on the server and closed rules. Tested. |
| Roles | Platform roles: owner, admin, manager, cashier, kitchen, waiter, staff. Lab permissions: `lab.register`, `lab.collect`, `lab.bill`, `lab.manage`, `lab.void`. |
| Super Admin | Staging switch per product, tenants, subscription, GST invoices, audit. |
| Subscription | Rs 499/month per business, Razorpay, GST tax invoice. |
| **Missing for a real LIS** | Test parameters, units, reference ranges, formulas, profiles, result entry, flags, verification and approval, report numbers, report templates and branding, PDF or print, QR verification, revisions, per-sample accession and rejection/recollection, refunds as records, dashboards, lab-specific roles, a catalogue importer, annual plan, trial. |

## 2. Independence
This module is implemented independently inside SCAN2PLATE: its own data, authentication and branding. No code, data, rates, endpoints, database or branding from any other product is used. The importer takes the **laboratory's own file**; only **fictional** sample data ships.

## 3. Design decisions
1. **Medical data = API only.** Results, reports and revisions live under `labData/{id}/...` (rules already deny browsers). Reads are role-limited and audited by id. Same design as patients.
2. **No clinical content ships.** Reference ranges, units and formulas are entered by each lab (or imported from its file). Sample data is fictional and marked as such. Flag logic (low, high, critical, within range) is a pure, unit-tested function of the lab's own ranges.
3. **Formulas** are stored as text and evaluated by a small safe expression parser (numbers, parameter names, + - * /, parentheses, a few functions). No `eval`. Divide-by-zero, missing inputs and out-of-range inputs give "not calculable", never a guess. Admin-only editing, versioned.
4. **Reports** are immutable once approved. A correction creates a new revision with a reason; old revisions stay viewable. Report number is per lab and gap-free.
5. **QR verification** is a public endpoint answering only "report number valid, issued by <lab>, date, revision status" for an unguessable token. No patient data.
6. **PDF**: A4 print layout (HTML/CSS) and the browser's Save as PDF first, with no new dependencies. A server-side PDF library can follow if reports must be emailed or archived.
7. **Roles**: lab roles (technician, pathologist/approver, collection staff, receptionist, billing) are added as **lab-scoped roles** on the membership, so restaurant, hotel and the other apps are unaffected.
8. **Refunds** are recorded (amount, reason, method, who). The platform still does not move money.
9. **Performance**: paginated, indexed queries, debounced search, catalogue cached per session and versioned, dashboard widgets load independently with skeletons (never a false zero). Query counts are asserted in tests.

## 4. Phases (each ends with tests, a PR and sign-off)
| Phase | Scope | Main risk |
|---|---|---|
| **1. Catalogue v2** | Categories, parameters (unit, decimals, ranges by age and gender, preparation text), profiles/packages, import with dry run, fictional samples | The range and age-band model must be right before results depend on it |
| **2. Samples and result entry** | Accession per sample, collect/receive/process/reject/recollect, result grid, flags, formulas, manual correction with history | Formula engine correctness |
| **3. Verification, approval, reports** | Technician verify, approver sign-off, report numbers, branded A4 template, print/PDF, revisions, QR | Report layout and legal wording |
| **4. Billing additions** | Packages in bills, refunds as records, daily/monthly collection, dues | GST treatment (accountant) |
| **5. Staff and dashboard** | Lab roles, dashboard widgets, recent activity, quick actions | Role migration |
| **6. Super Admin and subscription** | Lab list, usage, suspension (no patient access), annual plan, trial, grace, renewal notice | Extend the existing subscription rules, do not fork |
| **7. Staging and audits** | Fictional labs and users (seed script run by the owner), Playwright flows, security and performance audits, deployment and rollback notes | Needs a Firebase staging project |

## 4a. Status
Phases 1 to 6 are merged. Phase 7 added the staging seed script (`scripts/lab-staging-seed.mjs`), a browser smoke test (`npm run test:e2e:lab`), a static security and performance audit in CI, `docs/LAB_DEPLOYMENT.md` (staging, deploy, rollback, launch checklist) and `docs/LAB_SECURITY_AUDIT.md`. The product remains **not launched** until the staging checklist in `docs/LAB_DEPLOYMENT.md` has been run by the owner.

## 5. Limits of the build environment
* No access to Firebase, Render or a staging project, so demo logins cannot be created from here. A seed script is provided for the owner to run against their own staging project; it generates passwords at run time and prints them once. Nothing is committed.
* Playwright and API tests run against the real backend with the in-memory Firebase stub (as today), not live Firebase.
* "Passed" means passed in those tests. Real-device printing, analyzers and Razorpay stay unverified until tested by the owner.
* Medical correctness of any range or formula is the laboratory's responsibility, and the product says so.

## 6. Decisions needed
1. Approve this phase plan, starting with Phase 1.
2. Lab roles as lab-scoped roles (recommended) or new platform-wide roles.
3. PDF: print and Save-as-PDF first (recommended), or a server-side PDF library now.
4. The laboratory's own test catalogue file (CSV or JSON) for the importer.
5. Who reviews report wording and consent text legally (DPDP, medical records).
