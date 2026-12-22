# Hospital / clinic front-office application (Phase 4)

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
- Audit entries record **ids only**, never a patient's name or phone (tested).
- Patient list is hidden until a search of 2+ characters.
- Firestore rules: only staff of that hospital can read; nobody can write from a browser; strangers and signed-out users are denied (rules test).
- The queue loads only the chosen day's visits.

## Privacy gaps you must decide on before real patients use it
- **Any staff member can read all patient documents** (reception, cashier alike): Firestore rules cannot hide a field from a role. Narrowing it needs reads to go through the API.
- **Reads are not audited**: only writes are logged. Who looked at a patient is not recorded.
- No consent capture, retention or deletion workflow, no data-export for patients.
- Data sits in the existing Firebase project with the rest of the platform, region and processor terms unchecked.
- Get legal advice on India's DPDP Act and your state's clinical-establishment rules before storing real patient data.

## Where the rules live
`public/js/hospital-core.js` -> `backend/hospital.js`
(`/api/hospital/:businessId`) -> `public/hospital.html`, `public/js/hospital.js`.
Permissions: `hospital.register` (all staff, cashier, manager, admin, owner),
`hospital.bill` (cashier+), `hospital.manage` and `hospital.void` (manager+).
Locked subscription returns 402.

## Tests
`test/hospital-core.test.mjs` (3), `test/hospital-api.test.mjs` (11, real
backend with stubbed Firebase), 1 rules test, headless-browser smoke run for
front-desk staff and a cashier (tabs by permission, queue actions, search-only
patients, visit and payment payloads, receipt, no HTML injection).

## Staging checklist (not done yet)
1. Deploy backend, then rules.
2. Create a hospital through the portal; add doctors; register patients; book visits; run the queue; collect, concede, void.
3. **Two front desks booking the last token of the same doctor at the same moment: exactly one succeeds and tokens are never duplicated.** The in-memory test stub cannot prove this.
4. **Two cashiers collecting the same visit at once: one receipt only.**
5. Front-desk staff get 403 on billing and doctors; a stranger's token cannot read any `hospital_*` document.
6. Privacy and legal sign-off (above) before real patient data.

## Not built yet
Clinical records, prescriptions, lab and radiology orders, IPD/beds/wards,
admissions and discharge, pharmacy and lab links, insurance/TPA, ABDM, doctor
logins and schedules, appointment slots and online booking, SMS/WhatsApp,
ambulance, medical-records requests. None appear in the UI.
