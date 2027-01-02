# HMS database schema

Cloud Firestore, project `scan2serve-23bf6`. Firestore has no fixed schema: this describes what `backend/hospital.js` writes. `test/hospital-security.test.mjs` fails if a hospital collection is missing from this file.

## Where things live

| Path | Who can reach it from a browser | Holds |
|---|---|---|
| `restaurants/{businessId}` | public read, owner write (shared by every SCAN2PLATE business) | business name, type, subscription state. **No patient data may ever be put here** |
| `restaurants/{businessId}/hospital_doctors` | staff of the business with a legacy staff record, and the owner | doctor list: no patient data |
| `restaurants/{businessId}/counters` | the owner | running numbers for receipts, UHID and so on |
| `hospitalData/{businessId}/…` | **nobody**, owner and Super Admin included | everything else below |
| `memberships/{uid}_{businessId}` | own record only, read only | role, `hospitalRole`, status |
| `auditLogs` | see `SECURITY-FIRESTORE.md` | who did what, by record id |

`{businessId}` in the path is what separates one hospital from another. There is no query that spans two hospitals.

## Conventions

- **Dates** are `YYYY-MM-DD` text in Indian time. `createdAt` / `updatedAt` are server timestamps.
- **Money**: fields ending in `Paise` are whole paise. OPD fees and OPD receipt totals (`hospital_visits.fee`, `hospital_bills.totals`), and ward, room and bed rates, are in rupees.
- **Names are copied** (`patientName`, `uhid`, `doctorName`) onto records that are printed or listed. Erasing a patient rewrites every copy.
- **Nothing financial or clinical is overwritten silently**: corrections add a reversal, a void mark or a numbered revision.

## Collections under `hospitalData/{businessId}/`

### People
| Collection | Id | Main fields |
|---|---|---|
| `hospital_patients` | auto | `uhid`, `name`, `nameLower`, `phone`, `gender`, `dob` or `age`, `guardianName`, `address`, `registeredOn`, `consent {given, version, by, at}`, `activeAdmissionId`; after erasing: `erased`, `erasedAt`, `erasedBy`, `erasedReason` |
| `hospital_staff` | auto | `name`, `designation`, `department`, `qualification`, `registrationBody`, `registrationNumber`, `phone`, `joinDay`, `note`, `active` |
| `hospital_attendance` | `{day}_{staffId}` | `day`, `staffId`, `staffName`, `status` (present, absent, leave, half_day), `note`, `markedBy` |

### OPD
| Collection | Id | Main fields |
|---|---|---|
| `hospital_visits` | `{patientId}_{doctorId}_{date}` | `patientId`, `uhid`, `patientName`, `doctorId`, `doctorName`, `speciality`, `date`, `token`, `status` (waiting, in-consult, done, no-show, cancelled), `statusReason`, `fee`, `gstPercent`, `hsn`, `billId`, `receiptNo` |
| `hospital_tokens` | per doctor and day | `next`, `doctorId`, `date` |
| `hospital_bills` | auto | `receiptNo`, `date`, `status` (paid, void), `visitId`, `patientId`, `totals`, `total`, `discountPercent`, `concessionReason`, `payment {mode, reference}`, `gstin`, `voidReason`, `voidedBy` |
| `hospital_consultations` | the visit id | note fields as typed, `revision`; earlier versions in `/revisions/{n}` |
| `hospital_prescriptions` | auto | `number`, `status` (issued, cancelled), `visitId`, `patientId`, `doctorId`, `doctorName`, `doctorRegistration`, `items[]`, `cancelReason` |

### Inpatient
| Collection | Id | Main fields |
|---|---|---|
| `hospital_wards` | auto | `name`, `code`, `floor`, `gender`, `bedChargePerDay`, `nursingChargePerDay`, `active` |
| `hospital_rooms` | auto | `wardId`, `name`, `roomType`, `bedChargePerDay`, `hasOxygen`, `hasAc`, `active` |
| `hospital_beds` | auto | `wardId`, `roomId`, `bedNo`, `bedChargePerDay`, `status` (available, occupied, blocked, cleaning), and while occupied `admissionId`, `patientId`, `patientName`, `uhid` |
| `hospital_admissions` | auto | `admissionNo`, `patientId`, `patientName`, `uhid`, `doctorId`, `wardId`, `roomId`, `bedId`, `bedNo`, `admissionType`, `attendantName`, `attendantPhone`, `attendantRelation`, `patientCategory`, `schemeName`, `schemeCardNumber`, `status`, `admittedDay`, `dischargedDay`, `dischargeNote`, `receivedPaise` |
| `hospital_bed_events` | auto | append-only: `kind` (admission, transfer, discharge, bed_status), from and to beds, `reason`, `by`, `at` |
| `hospital_discharge_summaries` | the admission id | summary as typed, `revision`; earlier versions in `/revisions/{n}` |
| `hospital_nursing` | auto | `kind: observation`, `admissionId`, `patientId`, `values {}`, `note`, `day`, `time`, `recordedBy`, `recordedByRole`. Append-only |

### Money
| Collection | Id | Main fields |
|---|---|---|
| `hospital_tariffs` | auto | price list: `code`, `name`, `chargeType`, `department`, `ratePaise`, `rateByClass {}`, `gstPercent`, `active` |
| `hospital_charges` | auto; `bed_{admissionId}_{day}` and `nursing_{admissionId}_{day}` for daily lines | `admissionId`, `patientId`, `name`, `chargeType`, `quantity`, `ratePaise`, `discountPaise`, `gstPercent`, `amountPaise`, `dayKey`, `auto`, `reversalOf`, `isReversed`, `reason`. The fixed id is what stops a day being charged twice |
| `hospital_payments` | auto | `receiptNo`, `admissionId`, `patientId`, `kind` (deposit, payment, refund), `mode`, `amountPaise`, `reference`, `note`, `date` |

### Pharmacy
| Collection | Id | Main fields |
|---|---|---|
| `hospital_drugs` | auto | `name`, `genericName`, `form`, `strength`, `hsn`, `gstPercent`, `reorderLevel`, `isScheduleH`, `isNarcotic`, `active` |
| `hospital_batches` | `{drugId}_{batchNo}` | `drugId`, `batchNo`, `expiryMonth`, `quantity`, `costPaise`, `ratePaise`, `mrpPaise`, `supplier` |
| `hospital_dispenses` | auto | `number`, `drugId`, `drugName`, `quantity`, `picks[]`, `amountPaise`, `patientId`, `admissionId` or `prescriptionId`, `controlled`, `orderNote`, `day` |
| `hospital_stock_events` | auto | append-only: `kind` (receive, adjust, dispense), `batchId`, `change`, `after`, `reason`, `by`, `day` |

### Tests, emergency, theatre, settings
| Collection | Id | Main fields |
|---|---|---|
| `hospital_investigations` | auto | `number`, `department` (lab, radiology), `testName`, `priority`, `clinicalNote`, `status` (ordered, in_progress, reported, cancelled), `patientId`, `doctorId`, `admissionId` or `visitId`, `chargeId`, `external`, `externalLab`, `consent`, `result`, `revision`; earlier results in `/revisions/{n}` |
| `hospital_emergency` | auto | `number`, `name`, `phone`, `patientId` (empty until registered), `complaint`, `triage` (1 to 5, chosen by staff), `arrivalMode`, `broughtBy`, `isMedicoLegal`, `status`, `outcomeNote`, `admissionId` |
| `hospital_ot` | auto | `number`, `admissionId`, `patientId`, `doctorId`, `procedure`, `theatre`, `day`, `time`, `status`, `record {preOpNote, operativeNote, postOpNote, consentTaken, revision}`; earlier notes in `/revisions/{n}` |
| `hospital_settings` | `profile` | `establishmentType`, `registrationNumber`, `registrationAuthority`, `gstin`, `declaredBeds`, contacts, `printFooter` |

## Counters (`restaurants/{businessId}/counters/`)

`hospital-uhid`, and one per financial year (`…-2026-27`) for `hospital-receipt`, `hospital-rx`, `hospital-admission`, `hospital-ipd-receipt`, `hospital-pharmacy`, `hospital-inv-lab`, `hospital-inv-radiology`, `hospital-er`, `hospital-ot`. Each holds `next`, and is read and advanced in the same transaction that writes the numbered record.

## Indexes

No composite index is declared for these queries. Each is one field, one range, or several equalities (`in` included) without ordering, which Firestore serves from its automatic indexes. This has **not** been run against the live database; if Firestore asks for an index, its error message contains the link that creates it.

## Not stored

Files, scans and photographs (no storage decision yet), Aadhaar or ABHA numbers, card or bank details.
