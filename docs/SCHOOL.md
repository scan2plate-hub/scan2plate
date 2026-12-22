# School / college application (Phase 4)

Status: **built and tested, not yet offered for sale.** `school` in
`public/js/products-catalog.js` keeps `launched: false`. Flip it only after the
staging checklist passes on the real Firebase project, then rebuild
(`npm run build:products && npm run build:chrome && npm run build:schema &&
npm run sync:copies && npm run build:sitemap && npm run stamp:cache`).

## What it does
| Area | Behaviour |
|---|---|
| Classes | Name + optional section (`Class 5 - A`), unique, can be switched off |
| Students | Admission number `A00001` issued by the server and never changed; guardian name and 10-digit phone required; class must exist and be running; optional fee concession 0-100%; status studying / left |
| Fee items | Name, amount, due date, one class or all. Saving a fee charges nobody |
| Raise a fee | Creates one **charge** per active student of the class, with the student's concession applied (rounded to the paisa). Charge id is `<feeId>_<studentId>`, so raising twice, or after new admissions, never double-charges. Editing a fee later leaves raised charges alone |
| Collect | Cashier+. Amount is spread over the student's open charges, oldest due date first (or only chosen charges). It can never exceed what is owed, no advance balance. Cash / UPI / card (no "credit"). Gap-free receipt `REC/<FY>/00001` |
| Waive | Manager+, reason required. Forgives only what is still owed; a waived fee can no longer be collected |
| Void receipt | Manager+, reason required. Gives the money back to the charges; receipt numbers are never reused |
| Attendance | Any staff. One register per class per day (`<classId>_<date>`); a later correction changes only the students it names. P / A / L only, only students of that class who have not left, no future dates; older than 7 days needs a manager |
| Screens | Attendance, fees due (overdue filter, KPIs), students, classes and fee items, receipts with daily KPIs and printable receipt |

## Where the rules live
`public/js/school-core.js` -> `backend/school.js` (`/api/school/:businessId`)
-> `public/school.html`, `public/js/school.js`. Rules: staff read `school_*`;
only the backend writes. Permissions: `school.attend` (all staff),
`school.collect` (cashier, manager, admin, owner), `school.manage` and
`school.void` (manager, admin, owner). Locked subscription returns 402.

## Fees and tax
Receipts carry **no GST** and say "Fee receipt". Whether a given fee is taxable
is for the institution and its CA to decide; nothing here assumes either way.
Nothing here is a government or board compliance claim.

## Tests
`test/school-core.test.mjs` (5), `test/school-api.test.mjs` (11, real backend
with stubbed Firebase), 1 rules test, headless-browser smoke run for a cashier
and a teacher (tabs by permission, mark-all-present, attendance and payment
payloads, receipt, no HTML injection from a student name).

## Staging checklist (not done yet)
1. Deploy backend, then rules.
2. Create a school through the portal; add classes, admit students (with and without concession), define and raise fees, collect part and full, waive, void, mark attendance.
3. **Two cashiers collecting from the same student at once: total paid never exceeds the amount owed.** The in-memory test stub cannot prove this.
4. **Raise the same fee from two browsers at once: still one charge per student.**
5. A teacher account sees only Attendance, and the API returns 403 for fees and admissions.
6. Raising a fee for a very large class (hundreds of students) completes (writes are chunked 400 at a time).
7. Have the school's accountant confirm receipt wording and tax treatment.

## Not built yet
Exams and report cards, timetables, homework, parent or student logins,
SMS/WhatsApp fee reminders, transport and hostel, library, staff payroll,
admission enquiries, fee heads with instalment plans, late fines, advance
balance or refunds, board/government reporting. None appear in the UI.
