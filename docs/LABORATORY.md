# Laboratory front office

Page: `/lab.html`. API: `/api/lab/:businessId/*`. Business type `laboratory`. Stays **`launched: false`** until the staging checklist below passes.

## What it is, and what it is not
A **front office** for a diagnostic lab: patient registration, a test catalogue with prices, orders with bills and part-payments, a sample number per order, and the *status* of each order (registered → sample collected → processing → report ready → delivered).

**It stores no test results, reports, reference ranges, interpretations or report files** (tested). It has **no result entry, no analyzer (machine) import, no report sharing and no patient portal.** A lab that needs those should keep using its own lab system alongside this. KhunTest Labs, for example, is a separate, full system on its own Firebase project; nothing here reads or changes it.

## How it works
| Step | Rule |
|---|---|
| Register patient | Lab number `L000001…` per business, permanent; same name + phone + age is refused as a duplicate; relatives may share a phone |
| Catalogue | Name, code, price, sample type, fasting, report time (hours), GST (default 0%, SAC 999316; confirm with your accountant) |
| Order | 1–30 distinct tests, prices **snapshotted**, bill totals computed on the server (GST-inclusive, rounded to the rupee), sample number `YYMMDD-001` restarting daily, bill number `LAB/2026-27/00001` gap-free per financial year |
| Payment | Cash, UPI or card. Pay in full, part, or nothing at registration; collect the balance later (up to 20 payments); never more than the balance |
| Concession | Manager/owner only, with a reason |
| Status | Forward one step at a time; technicians may move it. Delivering with a balance due is allowed but asked about and audited |
| Cancel | Manager/owner, reason required, only before processing starts. The bill is voided in the same step. **The platform does not refund money:** the order is flagged with the amount to hand back |
| Home collection | Address required |

Roles: owner/admin/manager everything; cashier registers, bills, collects; staff (technician) registers patients and moves status; waiter nothing.

## Privacy
Same design as the hospital app (`docs/HOSPITAL.md`):
- **Patient data cannot be read from a browser at all.** Patients, orders and bills are stored under `labData/{businessId}/…`, which the Firestore rules close to every browser, owners included. Only the test catalogue (no personal data) is readable by staff.
- Every read goes through `/api/lab/:businessId`, limited by role: patient search and the day's orders need lab-staff access or above; bills and dues need cashier or above; export and erase need manager or above.
- **Every read is audited by id only** (never a name, phone or search text): `patient_search`, `patient_viewed`, `orders_viewed`, `bills_viewed`, `dues_viewed` (one line per person per window, not per refresh), `patient_exported`, `patient_erased`.
- Search needs 2+ characters, matches the start of a name, a phone number or a lab number, and returns at most 20 results.
- **Consent**: a new patient needs the front-desk confirmation, recorded with who, when and wording version `v1`. The wording is yours to review with a lawyer.
- **Export** (manager+): one patient's registration data, orders and bills as JSON. No test results exist to export.
- **Erase** (manager+, reason, irreversible): name, phone, date of birth, age, gender, guardian and address are removed, as are the home-collection address and referring doctor on their orders; orders and bills then show "Erased patient". Lab number, sample and bill numbers, tests and amounts stay (accounting records). Refused while an order is still open. An erased patient cannot be edited or ordered for.
- Still yours: retention periods (nothing is deleted automatically), backups, data region and processor terms, and legal advice on the DPDP Act. Treat this as business records, not a medical record system.
- Patients registered before this change stay at `restaurants/{id}/lab_*` and are **not visible** in the new screens. Nothing is deleted (see "Existing data" in `docs/RELEASE.md`).

## Test catalogue v2 (Phase 1 of `docs/LAB_LIS_PLAN.md`)
Still **no results are entered or stored**. This phase only defines *what a result will look like*, so later phases can build on a correct model.

| Piece | What it does |
|---|---|
| Test | Existing fields plus **category**, **preparation instructions**, **method** and a list of **parameters** (up to 60) |
| Parameter | Name, type (**number**, **text** or **choice**), unit and decimals (numbers), choices, and up to 12 reference **ranges** |
| Range | By **sex** (any/male/female) and **age band** (whole days; the form takes years, months or days), with low, high, critical low and critical high, or an expected value for text and choice parameters |
| Range choice | The patient's own sex beats an "any" band; age is `[from, to)`, so a boundary age belongs to the older band; two bands for the same sex may not cover the same ages; an unknown age matches only an all-ages band. When nothing matches there is **no range, never a guess** |
| Profile | A named bundle of catalogue tests with its own price. Stored and listed. **Not yet orderable** (Phase 4) |
| Import | CSV (header row) or JSON, up to 1000 tests a time, matched on **code** (same code updates, others are added). **Check file** is a dry run that changes nothing. A real import refuses to start while any row is invalid unless you tick "import the valid rows". A row with no parameters keeps the stored ones |
| Versioning | Every definition change raises the test's `version` (used by report snapshots in Phase 3) |

**No clinical content ships.** There are no built-in reference ranges, units or formulas, and no suggestions. Everything is typed or imported by the laboratory, which is responsible for its clinical correctness. Sample files (`docs/samples/`, `scripts/make-lab-sample-catalogue.mjs`) are fictional: made-up names, prices and placeholder numbers.

**Where it is stored:** the live list document (`restaurants/{id}/lab_tests`: name, price, category, parameter count) is what screens read. The parameters and ranges are a second document (`labData/{id}/lab_testdefs/{testId}`) closed to every browser and read through `GET /api/lab/:id/tests/:testId` (lab staff and above); only managers and above can change it. Profiles are `restaurants/{id}/lab_profiles` (readable by staff, written by the API).

**Performance:** the list screen holds only lean documents, shows 50 rows at a time, debounces search (200 ms) and filters by category in memory; parameters load only when a test is opened. Importing 700 tests is tested (two writes each, batched by 100).

Known limits: the rules give a business owner a broad grant over their own `restaurants/{id}/` path (true for every product), so an owner's browser can write that tenant's own catalogue and profile documents directly; the clinically important part (parameters and ranges) is under `labData/` and cannot be written from any browser. Tests: `test/lab-catalogue-core.test.mjs` (11), `test/lab-catalogue-api.test.mjs` (10), plus the rules test.

## Not built
Result entry and reports; analyzer integration; report sharing/WhatsApp; patient login; multi-branch collection centres; referral-doctor commissions; reagent and stock; refunds; credit accounts for corporate clients; barcode/label printing (the Bridge can print slips, but this app is not wired to it yet).

## Tests
`test/lab-core.test.mjs` (8), `test/lab-api.test.mjs` (23, real backend, including consent, search, role limits, audit by id, export and erase), one rules test (patient data closed to every browser, owner included), browser smoke run for owner and technician (page reads only the test catalogue from Firestore).

## Staging checklist (not done)
1. Enable staging for **laboratory** in the Super Admin console and create a staging business.
2. Add 5 real tests; register two patients; place an order with two tests, part-pay it, collect the rest from the *Billing & dues* tab, print the bill.
3. Two cashiers register orders at the same time: sample and bill numbers must differ, with no gaps.
4. Move one order through every status as a technician; cancel another as a manager and check the refund warning.
5. Check the sample numbers restart at 001 the next day and bill numbers continue.
6. As a waiter, confirm no access. Expire the subscription, confirm the app locks.
7. Have the lab's accountant confirm the GST treatment and SAC code before pricing anything.
