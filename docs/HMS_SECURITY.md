# HMS security

Scope: `backend/hospital.js`, `backend/access.js`, the hospital parts of `public/js/rbac.js` and `firestore.rules`, and the hospital screens. Reviewed 2 January 2027 by reading every route, with the results turned into automated tests. This is a **self-review, not an independent penetration test**. It makes no claim of compliance with the DPDP Act, ABDM, NABH or any other scheme.

## How a request is checked

Every hospital route runs the same four steps, in this order, and a test fails if one is missing:

1. **Rate limit**: too many requests gives 429.
2. **Login**: a valid Firebase ID token, or 401.
3. **Permission** (`guard`):
   - the caller must be the owner or an active member of *this* business, looked up in the database and never taken from the browser. Otherwise 404, so an outsider cannot tell whether a hospital exists;
   - the business must be a hospital, otherwise 404;
   - the role must hold the named permission, otherwise 403;
   - the subscription must be active, otherwise 402;
   - every record id must be a plain id, otherwise 400.
4. **Handler**: validates and length-limits input, then works only inside `hospitalData/{businessId}/…`.

Firestore rules close `hospitalData` to every browser, so going around the API is not possible with a login, including an owner's or a Super Admin's.

## Who can do what

| Role | May |
|---|---|
| Receptionist | register, book, move the queue, collect, admit and discharge |
| Doctor | clinical notes, prescriptions, orders, theatre notes, **for patients booked or admitted under their own linked doctor profile**; admit and discharge |
| Nurse | read clinical records, record observations, triage, admit and discharge |
| Accountant | receipts, inpatient bills, reports |
| Pharmacist | stock, dispensing, look up a prescription by number |
| Laboratory technician | carry out orders and record results |
| Hospital manager | everything administrative: **no clinical records** |
| Owner, administrator | everything; clinical reads are logged |

The exact list, route by route, is in `HMS_API_DOCUMENTATION.md`.

**Limits of the doctor restriction.** Patient search, the day's queue, the bed board and the emergency list are shared by everyone on duty. Any doctor or nurse may admit, transfer or discharge, and may work on an emergency case, because those cannot wait for one named person. Nurses see all clinical records of their hospital.

## Super Admin

A Super Admin login has no route into a hospital's records: all hospital routes answer 404 (tested). There is no "support access" feature. If one is built, it must be time-limited, granted by the hospital and logged.

## Findings of this review

| # | Finding | Result |
|---|---|---|
| 1 | Every route has rate limit, login and permission | Confirmed for all routes, now enforced by a test |
| 2 | One hospital cannot reach another | Confirmed for all routes |
| 3 | **Erasing a patient left copies** of the name on admissions, inpatient receipts, dispenses, tests, emergency and theatre records, plus the relative's name and phone | **Fixed**: every copy is rewritten. Erasing now waits until the patient is discharged and has no open emergency case |
| 4 | **Hospital managers could open the surgeon's operation notes**, though that role is meant to have no clinical access | **Fixed**: they see the booking, not the notes |
| 5 | Correcting operation notes replaced the earlier version | **Fixed**: earlier versions are kept |
| 6 | A doctor could move, or cancel, another doctor's OPD visits, and send out another doctor's test orders | **Fixed**: own patients only |
| 7 | Pharmacist, accountant and laboratory logins received the relative's phone number, scheme details and free-text discharge notes with the admission list | **Fixed**: bed, patient, doctor and dates only |
| 8 | The front desk received the clinical outcome note of closed emergency cases | **Fixed** |
| 9 | Record ids were not checked for `/`, which could address a nested record within the same hospital | **Fixed**: refused with 400. It did not cross into another hospital |
| 10 | The hand-typed reason for voiding a receipt was copied into the audit log | **Fixed**: it stays on the receipt only |
| 11 | The patient export left out admissions and inpatient bills | **Fixed**; clinical records are counted, not included |
| 12 | A doctor's order list could miss their own orders when the hospital had more than 300 | **Fixed** |
| 13 | A doctor profile could be linked to a login that is not a doctor | **Fixed** |

## Patient data rules

- **Consent** is confirmed at registration, with who, when and which wording version. Sending a test to an outside laboratory needs its own confirmation.
- **Erase** removes name, phone, age, gender, date of birth, address, guardian, attendant and scheme card number. It keeps UHID, receipt numbers, amounts, and clinical records without the name. **Free text is not searched**: if staff typed a name inside a note, it stays there. Backups keep the old data until they expire.
- **Audit log** holds ids, counts and the staff member's email, never a patient's name, phone or typed reasons. Repeated refreshes of a list are logged once every ten minutes per person. An audit write that fails does not stop the work; it is reported in the server log.
- **Server logs** carry error messages and request paths without the query text. Paths contain record ids.
- **No clinical judgement**: the software stores what staff type. It does not flag, score, interpret or suggest.

## Secrets

Keys live only in Render's environment settings. The Firebase web configuration in the site is public by design and grants nothing by itself. Never paste a key into a document, an issue or a chat; if that happens, rotate it.

## Still open

- No independent penetration test. Get one before real patients.
- No two-step login, and no automatic sign-out on a shared computer. Use separate logins and lock the screen.
- Rate limits are per server, held in memory, and have not been measured with several busy hospitals.
- `CORS_STRICT` and `CORS_ORIGINS` should be set on Render.
- The audit log cannot be edited or deleted, but other parts of the platform may add to it without the hospital API, so one entry alone is not proof.
- Owners can write the number counters and doctor list directly, as they can for the rest of their business settings.
- Retention period, privacy notice and consent wording need a lawyer.
- Shared platform rules outside the hospital module need their own review before launch.

## If something goes wrong

1. Turn off the login in **Team**: access ends at once, because membership is checked on every request.
2. Note the time and what was seen. Do not delete anything.
3. Look in `auditLogs` by `restaurantId` and `performedByUid`.
4. Rotate any key that may be exposed.
5. Ask a lawyer promptly about notifying patients and the authorities.
