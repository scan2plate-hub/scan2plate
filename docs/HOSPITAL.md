# Hospital / clinic front-office application (Phase 4)

> **Kept for history.** This describes the first version, which held no clinical data. The product now includes clinical records, inpatients, pharmacy, tests, emergency, theatre and staff. Current documents: `HMS_ADMIN_GUIDE.md`, `HMS_API_DOCUMENTATION.md`, `HMS_DATABASE_SCHEMA.md`, `HMS_SECURITY.md`, `HMS_TEST_REPORT.md`, `HMS_DEPLOYMENT.md`.

Status: **built and tested, not yet offered for sale.** `hospital` in
`public/js/products-catalog.js` keeps `launched: false`. Flip it only after the
staging checklist passes on the real Firebase project and the privacy items
below are signed off, then rebuild (`npm run build:products && npm run
build:chrome && npm run build:schema && npm run sync:copies && npm run
build:sitemap && npm run stamp:cache`).

## Scope: front office only. This is NOT a medical record system
It handles registration, doctors, the daily OPD queue and consultation fee
billing. It **does not accept or store clinical information**: no diagnosis,
prescription, symptoms, notes, test results, images or vitals. This is
enforced (extra fields are dropped by the API; a test proves it) and the
screen says so. The website must not describe it as an EMR/HMS, as
ABDM/ABHA-integrated, or as NABH/HIPAA/DPDP compliant: none of that is built.

## What it does
| Area | Behaviour |
|---|---|
| Doctors | Name, speciality, consultation fee, GST % (default **0**; confirm with your accountant), daily token limit (0 = none), on/off. Visits already booked keep the fee they were booked at |
| Patients | Name, 10-digit phone (relatives may share one), gender, date of birth **or** age, optional guardian and address. Server-issued UHID `P000001`, never changed. The same name + phone + age/DOB cannot be registered twice (409 names the existing UHID) |
| OPD visit | Book today or up to 14 days ahead. **Token numbers count up per doctor per day** from 1, issued inside a transaction; a doctor's daily limit is enforced. One live visit per patient, doctor and day; a cancelled or no-show visit can be rebooked with a new token (old tokens are never reused) |
| Queue | waiting → in-consult → done; waiting → no-show or cancelled (reason required). A billed visit cannot be cancelled until its receipt is voided |
| Fee | Taken from the visit's booked fee, not from the browser. Receipt `OPD/<FY>/00001`, gap-free, paid once per visit; cash/UPI/card only. Concession (0-100%) only by a manager or owner, with a reason, recorded on the receipt |
| Void | Manager+, reason required; the visit becomes payable again; numbers never reused |
| Screens | Queue (per doctor and day, KPIs, call in / done / no-show / cancel / collect), patients (**search-only: the full list is never shown**), receipts with daily totals, doctors |

## Privacy measures built in
- **Patient data cannot be read from a browser at all.** Patients, visits, receipts and token counters are stored under `hospitalData/{businessId}/…`, which the Firestore rules close to every browser, owners included. (They are not under `restaurants/{id}/` because the owner's wildcard grant there cannot be cancelled by a deny.) Only the doctor list, which holds no personal data, is still readable by staff.
- Every read goes through `/api/hospital/:businessId`, limited by role: patient search and the day's queue need front-desk access or above; receipts need cashier or above; export and erase need manager or above.
- **Every read is audited, by id only** (never a name, phone or the search text): `patient_search` (result ids), `patient_viewed`, `queue_viewed` and `receipts_viewed` (once per person and day or session window, not per refresh), `patient_exported`, `patient_erased`.
- Search needs 2+ characters, matches the start of a name, a phone number or a UHID, and returns at most 20 results. The full list is never sent.
- **Consent**: registering a new patient requires the front desk to confirm the patient (or guardian) was told how details are stored and agrees. Who confirmed it, when and which wording version (`v1`) are recorded. The wording itself is yours to review with a lawyer.
- **Export** (manager+): one patient's registration data, visits and receipts as a JSON file. It holds no clinical data because the system stores none.
- **Erase** (manager+, reason required, cannot be undone): name, phone, date of birth, age, gender, guardian and address are removed; the patient, their visits and their receipts then show "Erased patient". UHID, token and receipt numbers and amounts stay because receipts are accounting records. The consent record stays as proof. It is refused while a visit is still open. An erased patient cannot be edited or booked.
- The queue loads only the chosen day's visits and refreshes every 20 seconds.

## Still your decision before real patients use it
- **Retention**: nothing is deleted automatically. How long registration and receipt data must be kept (tax law, clinical-establishment rules) is for you and your accountant or lawyer. Erase is manual, per patient.
- Erase does not touch backups, and audit logs keep record ids and UHIDs only.
- Data sits in the existing Firebase project with the rest of the platform; region and processor terms are unchecked.
- Get legal advice on India's DPDP Act and your state's clinical-establishment rules before storing real patient data.
- Patients registered before this change stay where they were (`restaurants/{id}/hospital_*`) and are **not visible** in the new screens. See "Existing data" in `docs/RELEASE.md`. Nothing is deleted.

## Where the rules live
`public/js/hospital-core.js` -> `backend/hospital.js`
(`/api/hospital/:businessId`) -> `public/hospital.html`, `public/js/hospital.js`.
Permissions: `hospital.register` (all staff, cashier, manager, admin, owner),
`hospital.bill` (cashier+), `hospital.manage` and `hospital.void` (manager+).
Locked subscription returns 402.

## Tests
`test/hospital-core.test.mjs` (3), `test/hospital-api.test.mjs` (19, real
backend with stubbed Firebase: consent, search, role limits, audit by id, export, erase), 1 rules test (patient data closed to every browser, owner included), headless-browser smoke run for
the owner and front-desk staff (the page reads only the doctor list from Firestore, search-only patients, consent required, export and erase buttons only for managers, no HTML injection).

## Staging checklist (not done yet)
1. Deploy backend, then rules.
2. Create a hospital through the portal; add doctors; register patients; book visits; run the queue; collect, concede, void.
3. **Two front desks booking the last token of the same doctor at the same moment: exactly one succeeds and tokens are never duplicated.** The in-memory test stub cannot prove this.
4. **Two cashiers collecting the same visit at once: one receipt only.**
5. Front-desk staff get 403 on billing and doctors; a stranger's token gets 404 from every read route; **a signed-in owner opening the Firestore console path `hospitalData/…` from the web SDK is denied**.
6. Privacy and legal sign-off (above) before real patient data.

## Not built yet
Clinical records, prescriptions, lab and radiology orders, IPD/beds/wards,
admissions and discharge, pharmacy and lab links, insurance/TPA, ABDM, doctor
logins and schedules, appointment slots and online booking, SMS/WhatsApp,
ambulance, medical-records requests. None appear in the UI.
