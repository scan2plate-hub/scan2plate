# HMS API

Base address: `https://scan2plate.onrender.com/api/hospital/{businessId}`. For the SCAN2PLATE screens; it is not offered as a public integration API. 75 routes. `test/hospital-security.test.mjs` fails if a route is missing here, and checks the "Who" column against the running server.

## Calling it

Send `Authorization: Bearer <Firebase ID token>` and, for POST, JSON. Success is `{ "success": true, … }`; failure is `{ "success": false, "error": "a sentence for the person" }` (a 401 has `error` only).

| Code | Meaning |
|---|---|
| 200 / 201 | done / created |
| 400 | something in the request is missing or not valid |
| 401 | not signed in, or the login has expired |
| 402 | the hospital's subscription is not active; **reads are closed too** |
| 403 | signed in, but the role does not allow it, or it is another doctor's patient |
| 404 | no such record, or this login does not belong to this hospital |
| 409 | not possible right now (bed taken, already paid, still admitted) |
| 429 | too many requests: 120 a minute from one address. Wait for `Retry-After` |
| 500 | a fault on our side; no details are shown |

There is no idempotency key. After a lost connection, read the record before sending a payment again: an OPD visit can be paid only once, but an inpatient payment sent twice is recorded twice.

Dates are `YYYY-MM-DD`, Indian time. Record ids are plain text without `/`.

"Who" lists the hospital roles; the **owner and administrator can use every route**. Roles are explained in `HMS_SECURITY.md`.

## Doctors and patients

| Route | What it does | Who |
|---|---|---|
| `POST /doctors` | Add, or change with `id`. `userUid` links a doctor's login | Manager |
| `POST /patients` | Register (needs `consent: true`), or change with `id` | Receptionist, Manager |
| `GET /patients` | `?q=` two characters or more: start of a name, phone, or a UHID. At most 20 | Everyone |
| `GET /patients/:id` | Registration details | Everyone |
| `GET /patients/:id/export` | One patient's registration, visits, receipts, admissions and inpatient bill; clinical records counted only | Manager |
| `POST /patients/:id/erase` | `reason`. Cannot be undone; 409 while admitted or a visit or emergency case is open | Manager |
| `GET /patients/:id/clinical` | Last 20 visits with diagnosis. A doctor sees their own only | Doctor, Nurse |

## OPD

| Route | What it does | Who |
|---|---|---|
| `GET /visits` | `?date=`, today if left out | Everyone |
| `POST /visits` | `patientId`, `doctorId`, `date` (up to 14 days ahead). Returns the token | Receptionist, Manager |
| `POST /visits/:id/status` | `status`: in-consult, done, no-show, cancelled (needs `reason`). A doctor: own patients only | Receptionist, Manager, Doctor |
| `GET /visits/:id/clinical` | Note and prescriptions. A doctor: own patients only | Doctor, Nurse |
| `POST /visits/:id/consultation` | Save the note; each save is a new revision | Doctor |
| `POST /visits/:id/prescriptions` | `items[]`, up to 20 | Doctor |
| `POST /prescriptions/:id/cancel` | `reason` | Doctor |
| `POST /visits/:id/investigations` | Order a test: `tariffId`, `priority`, `clinicalNote` | Doctor |
| `POST /visits/:id/payment` | `payment {mode, reference}`. The fee comes from the visit. `discountPercent` needs a manager and a `reason` | Receptionist, Accountant, Manager |
| `GET /bills` | Last 100 OPD receipts | Receptionist, Accountant, Manager |
| `POST /bills/:id/void` | `reason` | Manager |

## Beds and admissions

| Route | What it does | Who |
|---|---|---|
| `POST /wards` | Add or change | Manager |
| `POST /rooms` | Add or change | Manager |
| `POST /beds` | Add or change | Manager |
| `GET /beds/board` | Every ward with beds and counts | Everyone |
| `POST /beds/:id/status` | available, cleaning, or blocked (needs `reason`) | Receptionist, Doctor, Nurse, Manager |
| `GET /admissions` | `?status=` admitted or discharged. Relative's details and notes are left out for pharmacist, accountant and lab technician | Everyone |
| `GET /admissions/:id` | One admission with its bed history; same limit | Everyone |
| `POST /admissions` | `patientId`, `bedId`, `doctorId`, optional attendant and scheme | Receptionist, Doctor, Nurse, Manager |
| `POST /admissions/:id/transfer` | `toBedId`, `reason` | Receptionist, Doctor, Nurse, Manager |
| `POST /admissions/:id/discharge` | `dischargeType`, `note`. 409 if money is due, unless a manager sends `allowOutstanding: true` and a note | Receptionist, Doctor, Nurse, Manager |
| `GET /admissions/:id/clinical` | Discharge summary | Doctor, Nurse |
| `POST /admissions/:id/discharge-summary` | Each save is a new revision | Doctor |
| `POST /admissions/:id/observations` | Record vital signs as read. At least one value | Nurse |
| `GET /admissions/:id/observations` | Latest first | Doctor, Nurse |
| `POST /admissions/:id/investigations` | Order a test; its charge goes on the bill | Doctor |

## Inpatient billing

| Route | What it does | Who |
|---|---|---|
| `GET /tariffs` | Price list | Receptionist, Accountant, Manager |
| `POST /tariffs` | Add or change a price | Manager |
| `GET /admissions/:id/bill` | Charges, receipts and balance | Receptionist, Accountant, Manager |
| `POST /admissions/:id/bed-charges` | Post missing bed days. Safe to repeat | Receptionist, Accountant, Manager |
| `POST /admissions/:id/charges` | `tariffId`, `quantity`. Hand-typed prices and discounts need a manager and a `reason` | Receptionist, Accountant, Manager |
| `POST /charges/:id/reverse` | `reason`. Adds a reversing line | Manager |
| `POST /admissions/:id/payments` | `kind` deposit, payment or refund (manager), `amount` in rupees, `mode`, `reference` | Receptionist, Accountant, Manager |

## Pharmacy

| Route | What it does | Who |
|---|---|---|
| `GET /pharmacy/drugs` | Drugs with batches and stock state | Pharmacist |
| `POST /pharmacy/drugs` | Add or change | Pharmacist |
| `POST /pharmacy/batches` | Receive stock | Pharmacist |
| `POST /pharmacy/batches/:id/adjust` | `quantity` counted, `reason` | Pharmacist |
| `GET /pharmacy/prescription` | `?number=`. Medicines only, no diagnosis | Pharmacist |
| `POST /pharmacy/dispense` | `drugId`, `quantity`, and `prescriptionId` or `admissionId`. Earliest expiry first; expired stock is refused | Pharmacist |
| `GET /pharmacy/dispenses` | `?day=` | Pharmacist |

## Laboratory and imaging

| Route | What it does | Who |
|---|---|---|
| `GET /investigations/catalogue` | Tests that can be ordered, without prices | Lab technician, Doctor, Nurse |
| `GET /investigations` | `?status=`, `department`, `admissionId`, `patientId`. Up to 300. A doctor: own orders only | Lab technician, Doctor, Nurse |
| `GET /investigations/:id` | One order with its result | Lab technician, Doctor, Nurse |
| `POST /investigations/:id/start` | Mark as being done | Lab technician, Nurse |
| `POST /investigations/:id/send-out` | `labName` and the patient's consent | Lab technician, Doctor |
| `POST /investigations/:id/result` | Result as typed. Changing a reported result needs a `reason` | Lab technician, Doctor |
| `POST /investigations/:id/cancel` | `reason`. Reverses the charge | Doctor, Manager |

## Emergency and theatre

| Route | What it does | Who |
|---|---|---|
| `POST /emergency` | `patientId` or `name`, and `complaint` | Receptionist, Manager, Doctor, Nurse |
| `GET /emergency` | Open cases, or `?closed=1&day=`. The outcome note goes to clinical roles only | Receptionist, Manager, Doctor, Nurse |
| `POST /emergency/:id/triage` | `triage` 1 to 5, chosen by staff | Doctor, Nurse |
| `POST /emergency/:id/start` | Treatment started | Doctor, Nurse |
| `POST /emergency/:id/close` | `status`, `note`; `admissionId` when admitted | Doctor |
| `POST /ot` | Book: `admissionId`, `procedure`, `theatre`, `day`, `time` | Doctor, Manager |
| `GET /ot` | `?day=`. A doctor: own list only | Manager, Doctor, Nurse |
| `GET /ot/:id` | One booking. The surgeon's notes are left out for a manager (`notesWithheld: true`) | Manager, Doctor, Nurse |
| `POST /ot/:id/status` | in_progress, completed, or cancelled (needs `reason`) | Manager, Doctor, Nurse |
| `POST /ot/:id/record` | Notes; each save is a new revision | Doctor |

## Staff, reports, setup

| Route | What it does | Who |
|---|---|---|
| `POST /staff` | Add or change | Manager |
| `GET /staff` | Staff list | Manager |
| `POST /staff/:id/active` | `active` true or false | Manager |
| `POST /attendance` | `day`, `marks[]` | Manager |
| `GET /attendance` | `?day=` | Manager |
| `GET /attendance/month` | `?month=YYYY-MM` | Manager |
| `GET /reports/summary` | `?from=&to=`, at most 93 days. Counts and money | Accountant, Manager |
| `GET /reports/admissions` | `?from=&to=`. Admission register | Accountant, Manager |
| `GET /profile` | Hospital details for printing | Everyone |
| `GET /setup` | What is still to be set up | Manager |
| `POST /setup/profile` | Save the hospital's details | Manager |

## Example

```bash
curl -s "https://scan2plate.onrender.com/api/hospital/YOUR_BUSINESS_ID/visits?date=2027-01-02" \
  -H "Authorization: Bearer YOUR_ID_TOKEN"
```

Creating a hospital, paying and managing the team use the shared platform API (`PLATFORM.md`, `SUBSCRIPTIONS.md`).
