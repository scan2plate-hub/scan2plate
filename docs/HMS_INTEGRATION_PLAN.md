# HMS integration plan

Status: **Option B approved by the owner. Slices 1 (roles) and 2 (consultation and prescription) built; slices 3 to 10 not started.** Phase 1 (audit) complete. Phase 2 design is in `HMS_ARCHITECTURE.md` section 4 to 6 and waits for the decisions listed there.** No HMS code has been added to the platform and the Hospital card still reads Coming Soon.

## Phases

| Phase | Output | Status |
|---|---|---|
| 1 Code audit | `HMS_FEATURE_AUDIT.md`, `HMS_ARCHITECTURE.md` | done |
| 2 Integration design | decisions in `HMS_ARCHITECTURE.md` section 6; then `HMS_DATABASE_SCHEMA.md`, `HMS_API_DOCUMENTATION.md`, `HMS_SECURITY.md` | waiting for the decisions |
| 3 to 5 Build in slices | slices 1 to 10 in `HMS_ARCHITECTURE.md` section 5 | not started |
| 6 Security and tests | tenant-isolation, role, subscription and regression tests; `HMS_TEST_REPORT.md` | not started |
| 7 Staging | separate Render service and separate Firebase project, demo hospital | not started |
| 8 Production | backup, rules deploy, release, verify restaurant/hotel/lab, flip `launched` | not started |

## Rules carried through every slice

Existing restaurant, hotel, laboratory and the hospital front office keep working, proven by their existing tests running unchanged; no patient data in logs or audit entries (ids only); no secrets in the repository; every route on the access chain; every slice has tests before it counts as done; no production deploy without the owner's explicit go-ahead.

## Slice 1: hospital roles and permissions (built)

- A membership of a hospital business may carry a `hospitalRole`: receptionist, doctor, nurse, accountant, pharmacist, lab technician, hospital manager. It is stored beside a platform role (`HOSPITAL_BASE_ROLE`), exactly as laboratory roles are, so existing rules and screens keep recognising the person. Owner and admin are unchanged.
- New permissions: `hospital.view`, `hospital.clinical`, `hospital.consult`, `hospital.nursing`, `hospital.pharmacy`, `hospital.reports` (beside the existing `register`, `bill`, `manage`, `void`). Hospital manager deliberately has no clinical permission. Owner and admin hold clinical permissions and every read is audited.
- Enforced on the server: `backend/hospital.js` guard uses `hospitalCan`. Reads now need `hospital.view`; the queue status route accepts register or consult (a doctor can move the queue but not book). The audit log records the hospital role.
- A person with no hospital role keeps exactly what they had. Team tab on the hospital page (owner and admin) adds people through the existing member route.
- Not yet used: clinical, nursing, pharmacy and reports permissions gate nothing until slices 2 to 8 add their routes.
- Tests: `test/hospital-roles.test.mjs` (8). Existing hospital, platform and laboratory tests pass unchanged.

## Slice 2: consultation note and prescription (built)

- **Where it lives:** `hospitalData/{businessId}/hospital_consultations` (one note per visit, each earlier version kept under `revisions/`) and `hospital_prescriptions`. Both are in the closed path, so no browser can read them; every access goes through `/api/hospital/:id` (`backend/hospital.js`).
- **Who:** writing needs `hospital.consult` (doctor, owner, admin), reading needs `hospital.clinical` (doctor, nurse, owner, admin). Hospital manager, receptionist and accountant get neither. A login with the doctor role may act only on visits booked with the doctor profile linked to that login (set in the Doctors tab by the owner or an admin; the server checks the login is an active member). A doctor with no linked profile is refused.
- **Prescriptions:** numbered per financial year (`RX/2026-27/00001`) from a transactional counter, immutable, cancelled with a reason and kept. The doctor's name and registration number are copied on at issue time. No patient name is stored on them; the print joins it from the visit.
- **Not interpreted:** nothing flags a value, suggests a diagnosis, or checks a drug, dose or allergy. The vitals limits are typing-error guards. The screen says so.
- **Audit:** ids only (visit, prescription number, revision). Never a diagnosis, medicine, name or phone (tested).
- **Export and erase:** export shows only the count of clinical records, because the manager who exports may not be allowed to read them. Erase removes contact details and keeps clinical records, and says how many it kept. **How long clinical records must be kept, and what a patient may ask to have deleted from them, is a legal question for you and your adviser; it is not decided here.**
- **Screens:** Consult button in the OPD queue, a consultation panel (vitals, note, earlier visits), a prescription table with Print and Cancel, doctor registration number and login link in the Doctors tab.
- **Tests:** `hospital-clinical.test.mjs` (9), `hospital-consult-core.test.mjs` (3). The consultation screen was driven end to end in a browser against a mocked API (save, issue, print, cancel, escaping); it has not been used against the real server and real data.
- **Not built:** drug or allergy checking, a medicine catalogue (free text for now; pharmacy slice links it), consent for sharing records, retention rules, attaching documents or lab results.

## Demo hospital (try it before the category is launched)

Hospital stays `launched: false`, so the public card still says Coming Soon and nobody can buy it. The Super Admin console already lets a not-yet-launched category be tried in staging, and the demo builds on that:

1. Super Admin console, Categories (Products tab): switch staging on for Hospital.
2. Press **Demo account** on the Hospital card. It creates a fictional hospital on a 14-day trial with one sign-in per role: Owner, Hospital manager, Receptionist, Doctor (Dr Demo Physician), Nurse, Accountant, Pharmacist. The passwords are shown once.
3. Sign in at the normal login with a demo email, then open the hospital from My businesses. Each role sees only what its role allows, which is the point of trying several.

The demo holds obviously fictional data (`Demo Patient One`, phone numbers that cannot be real, placeholder clinical wording marked fictional): six patients, two doctors, today's queue (waiting, with the doctor, done), and one finished consultation with a prescription. Its sign-ins use `example.com` addresses, which cannot receive mail. Tested against the real routes (`test/hospital-demo.test.mjs`). Only the modules built so far appear: registration, OPD queue and fees, consultation and prescription, team, and (slice 3) wards, beds and inpatients: two wards with six beds and one admitted patient with a small bill (price list, bed charge, deposit).

Going public is a separate switch (`launched: true` in `public/js/products-catalog.js` plus the website card) and stays off until the owner decides, because a paying customer would be storing real patient data in a product whose inpatient, billing, pharmacy and backup parts are not built or tested.

## Slice 3: wards, beds and inpatient admission

**Ported from the old HMS:** `countBeds` (occupancy is measured against usable beds, so a ward with half its beds blocked and the rest full is 100%, not 50%), `bedCharge` (bed, then room, then ward; an unset rate falls through, a zero rate is a real price), `stayDays` (calendar days crossed, both ends counted, at least one; here it takes IST day keys), and the rule that a discharged bed goes to **cleaning**, never straight back to available. **Not ported:** its browser-side Firestore transactions and its plan `maxBeds` check (pricing is undecided; a server-side cap of 2,000 beds per hospital stands in).

**Where it lives:** `hospitalData/{id}/hospital_wards, _rooms, _beds, _admissions, _bed_events, _discharge_summaries` (all closed to browsers; the bed board shows patient names so it is served only by the API). Routes: `GET /beds/board`, `POST /wards|/rooms|/beds` (`hospital.beds`), `POST /beds/:id/status`, `POST /admissions`, `/admissions/:id/transfer`, `/discharge` (`hospital.admit`), `GET /admissions[/:id]`, `POST /admissions/:id/discharge-summary` (`hospital.consult`, a doctor only for their own patients), `GET /admissions/:id/clinical` (`hospital.clinical`).

**No double allocation:** admit, transfer and discharge each run in one Firestore transaction that re-reads the bed, the patient and the admission. A test sends three admissions for one bed at the same moment and exactly one succeeds. A patient with a live admission cannot be admitted again; an occupied bed cannot be freed, blocked or taken out of service by hand; a master-data edit can never change a bed's status or attach a patient.

**Roles:** receptionist, doctor, nurse and hospital manager may admit, transfer and discharge and change bed status (`hospital.admit`); only the manager (and owner/admin) sets up wards and beds (`hospital.beds`); only clinical roles read the discharge summary; only a doctor writes it. **History:** every admission, transfer and discharge appends a bed event; summaries keep earlier versions. **Audit:** ids only.

**Expired subscription:** the whole hospital locks (402), the same as patients and visits. Data is kept, not deleted. Whether read-only access should stay open after expiry is a product decision for the owner.

**Not yet:** billing of the stay (slice 4), nursing notes, and a printable discharge summary. The discharge summary is text the doctor writes; nothing is calculated or interpreted.

## Slice 4: inpatient billing

**Ported from the old HMS:** the price list with per-room-class rates (an absent class falls back to the base rate, an explicit zero is a real price), line arithmetic (discount before tax, rounded once), the bill as a *sum of lines and receipts with no stored total*, reversal by a negative line that keeps the reason (nothing deleted), deposits/payments/refunds as separate figures, the split `balance` / `refundDue` (never a signed balance), and idempotent daily bed charges. **Changed:** money is whole paise (integers) instead of rounded rupees; every step runs server-side.

**Where it lives:** `hospitalData/{id}/hospital_tariffs, _charges, _payments` (closed). Routes: `GET|POST /tariffs`, `GET /admissions/:id/bill`, `POST /admissions/:id/charges`, `/bed-charges`, `/payments`, `POST /charges/:id/reverse`; `GET /admissions?status=discharged` lists stays to settle.

**Safeguards (all tested):**
- One bed line and one nursing line per admission per day: the document id is fixed by admission and day and written only if absent, in a transaction. Three simultaneous requests post each day once.
- Bed charges are posted on admission, before a transfer (days so far are billed at the bed being left), and before discharge; the bill screen can post missing days.
- Reception and accounts may charge only from the price list. A hand-priced line needs a manager and a reason. A discount needs a manager and a reason and is applied before tax; a line that comes to zero is refused.
- A wrong charge is reversed (`hospital.void`), never deleted; a reversal cannot be reversed; the pair stays on the printed bill.
- Receipts: numbered `IPR/<FY>/00001` from a transactional counter (six simultaneous deposits get six numbers). A running `receivedPaise` on the admission is updated in the same transaction, so a refund can never exceed what was received even when two refunds race. Refunds need a manager and a reason; card/UPI/cheque/claim modes need a reference.
- **A normal discharge waits for the bill.** Outstanding money blocks it (409, amount in the message). A manager can discharge anyway with a note and the balance stays open. Referred, left-against-advice, absconded and expired exits are never blocked. Receipts can still be taken after discharge; charges cannot.
- Only billing roles (reception, accounts, manager, owner/admin) see bills; nurses and doctors do not. Audit logs hold ids and amounts, never names.

**Tax:** the rate is before tax and GST is added on top per tariff (default 0%: most clinical services are exempt). The owner's accountant must confirm the rate for each tariff. Bills here are **not GST tax invoices**; the existing invoice features are unchanged.

**Not yet / owner decisions:** insurance or scheme claim tracking and TPA approvals, package pricing, bill print header/footer wording and a bill-number prefix setting, credit notes, and whether the day-of-transfer should bill the higher bed.

## Slice 5: pharmacy

**Ported from the old HMS:** the drug master, batches with expiry, first-expiry-first-out allocation (undated stock last, expired stock never used to fill a shortfall), usable/expired stock, reorder against *usable* stock, the rule that a drug is usable to the end of its expiry month, and all-or-nothing dispensing across batches. **Changed:** stock is in whole units and money in paise; dates are IST day keys; every step runs server-side in a transaction.

**Where it lives:** `hospitalData/{id}/hospital_drugs, _batches, _dispenses, _stock_events` (closed). All routes need `hospital.pharmacy` (pharmacist, owner/admin). Routes: `GET|POST /pharmacy/drugs`, `POST /pharmacy/batches` (goods received), `POST /pharmacy/batches/:id/adjust`, `POST /pharmacy/dispense`, `GET /pharmacy/prescription?number=`, `GET /pharmacy/dispenses`.

**Safeguards (tested):** a batch needs a number, a real expiry and a selling rate; an already-expired batch cannot be received; a repeat of a batch number adds to it, and a different expiry under the same number is refused. A dispense re-reads every batch inside one transaction, so a shortfall, an expired batch or a race changes nothing: three simultaneous sales of 4 units from 10 leave stock exact and never negative. Dispensing to an admitted patient writes one bill line per batch into the same transaction (stock and charge cannot disagree); a discharged patient cannot be dispensed to. A count correction needs a reason and is kept as a stock event with before and after. Every receive, dispense and correction is an append-only stock event.

**Prescriptions:** the pharmacist looks an issued prescription up by number and sees the medicines and the patient's name and UHID, and what has already been dispensed. The diagnosis and consultation note are not returned. A cancelled prescription cannot be dispensed against.

**Controlled drugs:** a drug can be marked Schedule H or narcotic. Dispensing one needs an issued prescription, or, for an inpatient, the name of who ordered it. The dispense is flagged in the audit log. The software records this; it does not decide what the law requires, and it does not keep a statutory narcotics register.

**Not built (owner decisions / later):** outpatient pharmacy *sales with payment* (an outpatient dispense is recorded with its amount but no receipt is taken), the general store and purchase orders/indents (goods received is recorded, with supplier and invoice number, but there is no purchase order workflow), returns to supplier, dispensing checks (allergy, interaction, dose: deliberately not done, clinical judgement stays with the pharmacist and doctor), matching a dispensed drug to a prescription line (the prescription names medicines as free text), and supplier invoices/GST input credit.

## Slice 6: laboratory and imaging orders (hospital side)

**Decision taken, and one left open.** The brief asks for a consent-based lab link and says never to merge lab tenants. This slice builds the part that needs no change to any laboratory business: **the hospital's own record of lab and imaging orders**, with consent recorded for sending a sample outside. The automatic link to a *separate SCAN2PLATE laboratory business* (the hospital's order appearing on that lab's worklist and the signed report coming back) is **not built**, because it writes into another tenant's data, needs that laboratory to accept the link, and needs changes to the laboratory module. That is a real architectural decision for the owner (see the open question in the closing message of this slice); nothing here blocks it.

**What it does:** a price-list entry can be marked laboratory or imaging (`department`, charge type investigation). A doctor orders a test for an admitted patient (charged to the inpatient bill in the same transaction at the room-class rate, numbered `LAB/<FY>/00001` or `RAD/...` from separate counters) or for an outpatient visit (recorded, not billed). The laboratory technician sees a worklist (urgent first), a nurse or technician marks the sample taken, and the technician (or a doctor, for imaging) types the result. Cancelling before a result reverses the charge with the reason. A reported result can be changed only with a reason and the earlier version is kept. Reports print exactly as typed.

**What it deliberately does not do:** no value is flagged, compared with a range, calculated or interpreted. The reference range on a line is whatever the person typed. The printed report says so.

**Sending out:** "sent to an outside laboratory" needs the laboratory's name and an explicit confirmation that the patient (or guardian) agreed to the sample and the details needed being shared; the consent, who recorded it and the day are stored. No data leaves the system: the outside result is typed in by staff.

**Roles:** new permission `hospital.investigate` (laboratory technician, owner/admin): worklist, results. Doctors order and read (only their own patients); nurses can mark a sample taken and read; reception, accounts, pharmacy and the manager cannot read results. Closed data path `hospital_investigations`; audit logs hold ids only, never names or values.

**Not built:** the cross-business lab link above, DICOM/PACS image storage, image or file attachments (no storage is set up), radiology appointments and machine scheduling, critical-value alerts (would be interpretation), outpatient investigation billing, panels/profiles of several tests, and sample barcode labels.

## Slice 7: nursing observations, emergency, operation theatre

**Principle kept from earlier slices:** everything is typed by a person and shown as typed. No early-warning score, no abnormal flag, no alert, no automatic triage level. The number ranges on observations only catch typing slips (a misplaced decimal); they are not clinical limits, and a pulse of 150 is stored like any other value.

**Nursing:** a nurse (or owner/admin) records temperature, pulse, blood pressure, respiratory rate, SpO2, weight, pain score, intake/output and a note against an admitted patient. Entries are append-only: no edit or delete route exists. Doctors read the chart for their own patients only. Closed data path `hospital_nursing`.

**Emergency:** reception, a nurse or a doctor registers an arrival (an unregistered patient can be entered as "Unknown" with a description, or linked by UHID). The triage level 1 to 5 is chosen by a nurse or doctor; the board lists by the level chosen, then arrival time; untriaged cases last. Only a doctor closes a case (admitted, discharged, referred, left against advice, expired); the last three need a note; "admitted" needs a real admission of the same patient. Medico-legal is a flag only. Numbers `ER/<FY>/00001`. Closed path `hospital_emergency`.

**Operation theatre:** a doctor (or the manager) books a slot for an admitted patient: procedure, theatre, date and time, surgeon, anaesthesia, team note. A second booking in the same theatre at the same time is refused (case-insensitive); cancelling frees the slot and needs a reason. Scheduled, in progress, completed or cancelled. Pre-operative, operative and post-operative notes and a "consent taken" tick are written by a doctor once the operation has started. Numbers `OT/<FY>/00001`. Closed path `hospital_ot`. Doctors see only their own bookings.

**Audit:** ids and counts only, never names, complaints, procedures or notes.

**Not built:** early-warning scores and alerts (interpretation), medication administration record and drug rounds, care plans, handover notes, shift rosters, emergency bed holding and fast-track billing, ambulance dispatch, OT consumables and instrument counts, surgical safety checklist, anaesthesia chart, OT charges posted automatically (charges are added to the bill by hand, as for any procedure), printing of nursing or OT records, and MLC police-intimation paperwork. The medico-legal flag does not create any legal document.

## Slice 8: staff, attendance, reports

**Staff (manager, owner/admin):** staff records with designation, department, qualification, council registration number and mobile, as entered (nothing is verified against a council register). Deactivate rather than delete, so past attendance keeps its name. Closed path `hospital_staff`. Not a login list: giving someone access is still done in Team.

**Attendance:** one mark per person per day (present, absent, leave, half day), re-marking replaces, future days refused, only people on the staff list. Month summary counts per person, exported as CSV. No shifts, overtime, leave balances or pay. Closed path `hospital_attendance`.

**Reports (accountant, manager, owner/admin, platform manager):** for a range of up to 93 days, per day and in total: OPD visits (cancelled left out), OPD collected (void receipts left out), admissions, discharges, IPD money received and refunded (net shown), pharmacy sales value, lab and imaging orders (cancelled left out), emergency cases, theatre operations (cancelled left out); collections by payment mode (refunds subtracted); beds in service and occupied now. Every figure is a count or sum of recorded documents; nothing is estimated. Output: on screen, CSV (cells starting with = + - @ are prefixed so a spreadsheet shows text instead of running a formula; amounts are plain numbers in rupees) and a print view that the browser saves as PDF. An admission and discharge register (numbers, UHID, patient, doctor, dates, outcome; no diagnosis) downloads as CSV. Audit logs the report kind, range and counts only.

**Limits:** a report reads at most 5,000 documents of each kind in the range; a larger hospital needs pre-computed daily totals (not built). Pharmacy is sales value, not profit or stock valuation. Reports are not a GST return, a cash book or an audited statement, and OPD and IPD receipts are not tax invoices. No revenue split by doctor or department, no outstanding-dues ageing, no insurance or scheme reports, no scheduled or emailed reports, no server-side PDF.

**Medical records (MRD):** the patient export and erase already built in earlier slices stay the way to give a patient their data. The admission register above is the MRD register. A per-patient "who opened my record" view is not built: audit logs hold record ids for each read, but there is no screen to search them by patient.

## Slice 10: registration, payment and first-run setup

**How a hospital comes into being (no new payment code):** hospital uses the platform's existing, already-tested business flow. An owner adds a business of product Hospital (`POST /api/platform/businesses`); the business record is created with `subscriptionStatus: expired`, `billingState: awaiting_first_payment`; every hospital route answers **402** until the Razorpay payment is verified by the server (the webhook writes the active state and expiry), after which the hospital opens. While the product is not launched only a Super Admin can create one, and only after ticking Staging; ordinary owners get "not available yet". The new tests walk this lifecycle on the hospital routes: unpaid (402) → paid (200) → expired (new paid work refused with 402, data kept) → renewed (everything back). The tenant's clinical data lives in closed paths and is created on first use, so no separate provisioning step exists or is needed. What is *not* exercised in these tests is the Razorpay checkout itself (covered by the existing subscription tests with a stub) and any of it on live Razorpay.

**New in this slice:** a Setup tab for the manager and owner. It shows which first-run steps are done (hospital details and a doctor with a fee are required; wards and beds, team logins, price list and pharmacy are optional) and saves the hospital's own details: type, registration number and authority, optional GSTIN (its check character is verified), declared bed count, contact and emergency numbers, and a footer line. These are printed on prescriptions, IPD bills and lab/imaging reports exactly as typed. Closed path `hospital_settings/profile`; every hospital role can read it for printing; only manager and owner write it; the audit log records that it was saved, not its contents. The demo hospital arrives set up.

**Stated plainly in the product:** the registration number is not checked against any register and the software does not certify registration or legal compliance.

**Not built:** a Super Admin Hospital section beyond the generic Categories card (list, View, plans, demo, staging), which already works for hospital businesses and shows no clinical data; an in-app registration form with hospital fields at the moment of purchase (the details are entered in Setup after the first payment instead); My Businesses changes (the existing list already opens hospital businesses in the hospital app); hospital-specific subscription tiers (still the single ₹499 plan).
