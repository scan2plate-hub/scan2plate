# Laboratory front office

Page: `/lab.html`. API: `/api/lab/:businessId/*`. Business type `laboratory`. Stays **`launched: false`** until the staging checklist below passes.

## What it is, and what it is not
A **front office** for a diagnostic lab: patient registration, a test catalogue with prices, orders with bills and part-payments, a sample number per order, and the *status* of each order (registered → sample collected → processing → report ready → delivered).

**Order, bill and patient records never carry test results or clinical notes** (tested). Results are entered and stored separately (see "Samples and results" below), and reports are issued with a QR check (see Phase 3). There is **no analyzer (machine) import and no patient portal.** The laboratory is independently implemented inside SCAN2PLATE: it uses no code, data, rates, endpoints, database or branding from any other product.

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
- **Export** (manager+): one patient's registration data, orders, bills and entered test results as JSON. Reports are not stored.
- **Erase** (manager+, reason, irreversible): name, phone, date of birth, age, gender, guardian and address are removed, as are the home-collection address and referring doctor on their orders; orders and bills then show "Erased patient". Lab number, sample and bill numbers, tests and amounts stay (accounting records). Refused while an order is still open. An erased patient cannot be edited or ordered for.
- Still yours: retention periods (nothing is deleted automatically), backups, data region and processor terms, and legal advice on the DPDP Act. Treat this as business records, not a medical record system.
- Patients registered before this change stay at `restaurants/{id}/lab_*` and are **not visible** in the new screens. Nothing is deleted (see "Existing data" in `docs/RELEASE.md`).

## Test catalogue v2 (Phase 1 of `docs/LAB_LIS_PLAN.md`)
This phase defines *what a result looks like*; results are entered in the next section.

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

## Samples and results (Phase 2 of `docs/LAB_LIS_PLAN.md`)
Needs the new backend deployed (not the case on the live Render service yet), and the product stays `launched: false`. **Update the public home-page wording ("stores no test results") when the product is launched.**

| Piece | Rule |
|---|---|
| Samples | One per sample type in an order (a test with sample type "none" needs none). Created when the order is registered, or when the bench is first opened for an older order, with a fixed id so there can never be duplicates. **Accession** = the order's sample number + `-1`, `-2`… (for example `260105-014-1`). A sample holds no name or phone, only the lab number |
| Status | waiting → collected → received → processing → completed, forward only. **Reject** (needs a reason) from collected, received or processing, and not once results exist. **Recollect** makes a new sample with accession `…-R1`, once per rejected sample. This is the bench status; the front-desk order status is separate and unchanged |
| Barcode | Code 39 label with the accession, checked against an independent reference implementation. Printed from the browser |
| Result entry | Needs a *received* or *processing* sample and the new `lab.results` permission (owner, admin, manager, technician; **not** cashier or waiter). Numbers, text or a listed choice; blank means not entered |
| Formulas | Set per parameter in the catalogue (admin) or applied from the formula registry (see "Formula registry" below). Arithmetic and conditions, parsed without `eval`: `+ - * / ^`, brackets, comparisons (`< > <= >= == !=`, 1 or 0), `ROUND`, `MIN`, `MAX`, `ABS`, `SQRT`, `LN`, `LOG10`, `EXP`, `IF(condition, then, else)` (only the chosen branch runs, so a condition can guard a division), `AND`, `OR`, `NOT` and `NA("reason")`. The patient is available as `AGE` (years), `AGE_DAYS`, `IS_MALE`, `IS_FEMALE`; an unknown age or sex makes the result "not calculable", never a guess. A missing input, a zero divisor, an invalid power or a non-finite result leaves the value **empty with a note, never 0**. Names are the parameter codes (dashes as underscores, capitals). A formula cannot use itself or form a circle, and a parameter coded `AGE` or `IS_MALE`... cannot be used in a formula. Calculated rows are shown read-only and marked "calculated ƒ"; hovering shows the formula and, if it came from the registry, its id and version. |
| Flags | Compared against the band for the patient's sex and age: normal, low, high, critical low/high; text and choice parameters compare with the expected value. No band means no flag |
| Corrections | Changing or clearing a saved value needs a reason; every save is kept in the result's history (who, when, old value, new value, reason). Nothing is overwritten silently |
| Definition snapshot | A saved result keeps the parameters, ranges and formulas it was entered against, so editing the catalogue later cannot silently re-judge it |
| Completion | A sample can be completed only when every test on it that has parameters is fully entered |
| Privacy | Results live in `labData/{id}/lab_results` and samples in `lab_samples`, closed to every browser. Reads are role-limited and logged by id (never values or names). Results appear in the patient **export**. **Erase** removes the identity, but result documents hold no name, phone or date of birth, only the patient id and lab number; whether to also delete results is a retention decision for the laboratory and its lawyer |

**Not built yet (Phase 3):** technologist verification, pathologist approval, report numbers, printable reports, PDF and QR.
Tests: `test/lab-results-core.test.mjs` (12), `test/lab-results-api.test.mjs` (15).

## Verification, approval and reports (Phase 3 of `docs/LAB_LIS_PLAN.md`)
**Review states.** A saved result is `entered`, then `verified` (technologist, permission `lab.verify`), then `approved` (approver, `lab.approve`: owner, admin, manager). Verifying needs every value entered. Any change to a result withdraws verification. An approved result is locked: the normal save refuses it, and an approver can **amend** it with a reason; the signed-off version is kept in the result's revision list and the history records who did what. An optional lab setting requires a different person to approve than the one who verified.

**Report design** (Report design tab, manager and above). The laboratory enters its own name, address, contact lines, registration/accreditation wording, footer, logo (embedded PNG/JPEG under about 100 KB; no external URLs) and up to five signatories. Nothing is pre-filled and a report cannot be issued without a name and a signatory.

**Layout, paper and numbering (Phase C).** The Report design tab also sets how a report *looks*, never what it says:
- **Layout:** Scan2Plate standard (the original), Minimal clinical, Modern diagnostic, Traditional pathology, Hospital style, Classic letterhead. Same results, ranges and flags in all of them.
- **Paper:** A4, A5 or Letter (the print dialog uses the same size). **Text size:** small, normal, large. **Accent colour** (hex).
- **QR code** on or off. **Letterhead:** untick *Print the laboratory name, address and logo* when you print on pre-printed paper, and set the blank space (0 to 80 mm) left at the top.
- **Report number prefix** (1 to 8 letters or digits, default `RPT`): `PREFIX/FY/000001`. It applies to the next new report; a report that already has a number keeps it, and every revision keeps its report's number.
- *Preview with sample data* shows the layout with clearly made-up values, before anything is issued.
- The layout is stored beside each issued report (not inside its frozen content), so a reprint looks as it was issued and a layout change alone never creates a revision. The report page lets staff switch layout or paper when viewing or printing; that changes nothing that is stored. A report issued before layouts existed prints in the standard layout.
- Printing reads one stored document and renders it in the browser, so it needs no extra lookups.

**Issuing.** An approver issues a report for an order. It includes the approved results, lists tests still pending, and is stored exactly as issued, so later catalogue or design changes never alter it. Report numbers are `RPT/<financial year>/<6 digits>`, gap-free per laboratory per year. If approved content changes, issuing again makes a new revision under the same number and marks the earlier one replaced; if nothing changed, no new report is made.

**Printing.** `lab-report.html` renders a stored report as A4 with the browser's Print / Save as PDF; reprints are identical. Each report carries a QR code to `verify.html?t=<token>`. The public check (`GET /api/lab-verify/:token`, no login, rate-limited, never cached) says only whether the report is genuine and current: laboratory name, report number, revision and date, never patient details or results. Tokens are 128-bit random. The QR encoder (`public/js/lab-qr.js`, versions 1-6) was cross-checked against an independent decoder.

**Access.** Report content lives under `labData/` (closed to browsers); `labVerify/` is closed to browsers too. Reads and issues are logged by id only.

Tests: `test/lab-report-core.test.mjs` (8), `test/lab-reports-api.test.mjs` (12).

## Billing additions (Phase 4 of `docs/LAB_LIS_PLAN.md`)
**Packages.** A profile created in the Test catalogue is sold as a package. An order may hold single tests, packages, or both (up to 30 tests in total, 5 packages). A package is one bill line at the package price, with the package's own GST rate and the usual concession and rounding. Its tests are added to the order, so samples and results work as normal. A test that is inside a chosen package cannot also be added on its own, and an inactive package or one with a missing test is refused. The GST rate on each package is whatever the laboratory enters; confirm it with your accountant.

**Refunds are records.** The app never moves money. When a cancelled order had money received, the order shows "refund due". After handing the money back, a manager or the owner presses **Record refund** with the amount, the mode (cash, UPI or card), a reference and a reason. Partial refunds are allowed up to what is still owed. Each gets a gap-free number per financial year. Only cancelled orders can be refunded.

**Ledger and collection report.** Every payment and every refund is also written to a ledger of money movements (date, mode, amount, receipt number; no patient names). The **Collection** tab adds the ledger by day or month and by cash, UPI and card: received, refunded, net, plus billed totals and concessions. Cancelled bills are counted separately and not as billed. A period can be up to a year. The cash line is net of cash handed back. It reads only from the ledger and bills, so payments taken before this release are not in it.

Tests: `test/lab-billing-api.test.mjs` (7) and additions to `test/lab-core.test.mjs`.

## Staff roles and dashboard (Phase 5 of `docs/LAB_LIS_PLAN.md`)
**Laboratory roles.** No new platform-wide roles were added. A person in a laboratory business may carry a `labRole` beside their platform role, and that decides what they can do in the laboratory screens and routes (`labCan` in `public/js/rbac.js`, used by both the browser and the server):

| Role | Platform role stored with it | Can |
|---|---|---|
| Front desk | cashier | register, bill, collect samples, collection report |
| Technician | staff | register, collect, enter results, verify |
| Pathologist / approver | staff | see the work list, enter results, verify, approve, amend, issue reports (no patient list, no billing) |
| Lab manager | manager | everything except approving results: catalogue, report design, concessions, cancellations and refunds |
| Administrator / owner | admin / owner | everything |

Someone with no `labRole` keeps exactly what their platform role gave them before, so existing teams are unaffected. A `labRole` overrides the stored platform role inside the laboratory only; the owner and administrators are never limited by it. Kitchen and waiter roles are refused for laboratories. The Team tab (owner and administrators) adds people who already have an account, changes or removes them, and shows a table generated from the same permission definitions.

**Dashboard.** `GET /dashboard`: today's orders by status, samples to collect and receive, results to verify and approve, incomplete results, overdue orders and open orders. Overdue means the order's expected date has passed (registration date plus whole days of the longest turnaround; never early). People who may bill also see today's billed, received and refunded money and all outstanding dues; people who may register patients also see the latest orders. Counts are read from the live records, capped at 300 each (the screen says so when capped), and refresh every minute while the tab is open. There are no charts of invented data, and "recent activity" is not shown because the audit log is not indexed for it.

**Fixes found while building this.** Cancelling an order now closes its unprocessed samples, so they leave the work list; and an order that already has results cannot be cancelled. Two stale notices on the page were corrected.

Tests: `test/lab-roles-api.test.mjs` (8) and updates to the Phase 3 and Phase 4 tests.

## Super Admin and subscription (Phase 6 of `docs/LAB_LIS_PLAN.md`)
Laboratories use the platform's existing subscription fields (`status`, `subscriptionStatus`, `planExpiryDate`, `billingState`), so Super Admin's Renew button, the Razorpay webhook mirror and the owner's renew page work unchanged. `public/js/lab-subscription-core.js` turns those fields into one state, used by the lab routes, the lab screen, My businesses and Super Admin:

| State | Meaning | What the laboratory can do |
|---|---|---|
| active | paid, more than 7 days left | everything |
| renewal due | ends within 7 days | everything, with a notice and a Renew button |
| trial | free trial running (Super Admin grants one, once, 1 to 60 days) | everything, with days left |
| grace | plan ended less than 7 days ago | everything, with a warning and the last working day |
| lapsed | grace over, or a trial ended (no grace after a trial) | **read-only**: orders, patients, reports and data export; no new work, no money screens |
| awaiting payment | never paid | nothing until the first payment or a trial |
| suspended | locked by Super Admin | nothing, except that issued reports can still be checked by their QR code |

The expiry day itself is still a working day. A trial is recorded as `trialEndsOn`; once a paid renewal moves the expiry date past it, the laboratory is simply active (no flag to clear). Annual plans, monthly plans and trial days are the existing plan system: create a plan with business type `laboratory` in Super Admin and set its monthly and yearly prices there. This release sets no prices.

**Super Admin** (Laboratories tab): every laboratory with its state, expiry and plan; search and filter; Start trial; Suspend and Reactivate (the existing routes, with a reason); and per-laboratory usage as **counts only** (patients, orders, orders in the last 30 days, reports issued, active staff). No route or screen in Super Admin can open a patient, order, result or report. The records are under `labData/`, which no browser can read (including Super Admin, which the rules test now asserts), and the lab API only admits members of the laboratory. Every Super Admin action on a laboratory is written to the audit log under that laboratory.

**Demo laboratory.** The Laboratories tab has a **Create demo laboratory** button. It makes one fictional lab with five sign-ins (owner, front desk, technician, pathologist, lab manager) on the reserved `example.com` domain, flagged `demo`, running a 14-day trial that ends by itself (then read-only). The passwords are generated on the server, shown once on screen and are never stored or logged; the response is not cacheable. At most five demo labs can be live at once, only Super Admin can create one, and a demo lab cannot see any other lab. It holds no patients until someone registers a made-up one. These are real sign-ins in whichever Firebase project the backend uses, so use the button on **staging**; on production, suspend a demo lab when you are done.

**Owner and staff:** the lab screen shows a banner for each state; owners and administrators get a Renew button that opens the existing renew page. My businesses opens a laboratory in grace or read-only instead of sending it straight to renewal.

**Payments.** Subscription payments go through the existing Razorpay flow. Nothing here was run against Razorpay. Before launch, run the owner's checklist with Razorpay **test** keys on the staging project: first payment, a renewal, a failed payment, an annual plan, and a cancelled subscription, and confirm each state above appears. No live payment has been made or tested.

Tests: `test/lab-subscription-core.test.mjs` (6) and `test/lab-superadmin-api.test.mjs` (7); the lab API and rules tests were updated for read-only mode and the Super Admin assertions.

## Master catalogue and price lists (Phase A of the integration plan)
**One master catalogue, many laboratories, each with its own prices.** Super Admin keeps a platform-wide catalogue in `labMaster/{code}` (tests, parameters, units, ranges, formulas, list price, a `sourceId` for traceability). The rules close it to every browser, Super Admin included; only `/api/superadmin/lab-master/*` reads or writes it, and every change is audited.

| Who | What |
|---|---|
| Super Admin → *Master catalogue* | Import a JSON or CSV file (up to 1000 tests per file, **Check file** first), see totals (tests, categories, parameters, formulas, priced/unpriced), search and switch tests on or off, change list prices in bulk with a reason, export the catalogue (the export imports back as "no change"), and read the reconciliation of the last imports |
| Laboratory → *Price list* | **Add tests from master** (copies the definition, starts at the master price, never overwrites the lab's own tests; a master code that matches a lab's own test is reported and skipped), **Update definitions from master** (keeps the lab's price, GST and on/off choice; a test whose parameters the lab edited is "detached" and left alone), edit prices inline, bulk change by percent/add/set with rounding, put added tests back on the master price, download and re-upload the price list as CSV (opens in Excel), and read each test's price history |

**Import rules.** Repeatable: the same code updates in place; an unchanged definition is left alone (content hash); a changed definition raises `version` and keeps the previous one in `labMaster/{code}/revisions/{version}`; an existing master price moves only if "update prices" is ticked. Duplicate codes in one file and invalid rows are counted and listed (first 200); a real run refuses a file with problems unless told to skip them. Every real run writes `labMasterImports/{id}` (total, created, updated, unchanged, duplicates, failed, source, who, when). Nothing is deleted.

**Price fields on a lab's test** (`restaurants/{id}/lab_tests/{testId}`): `price` (what billing uses), `masterPrice` and `masterCode`/`masterVersion` (reference only), `discountPercent`, `offerPrice` with optional `offerFrom`/`offerTo`, `emergencyPrice`, `pendingPrice` with `pendingFrom` (effective date), `gstPercent`, `active`. Billing charges `sellPrice()` (`public/js/lab-price-core.js`): emergency price when the order is marked urgent, else the offer inside its dates, else the standing discount, else the price. The order and bill keep the price charged, so later changes never rewrite history. Every price change needs a reason and is recorded in `labData/{id}/lab_pricehistory` (closed to browsers) and the audit log. Only a manager or the owner can change prices.

**Not in this phase:** report templates, the formula registry and editor (Phase B), microbiology, doctors/expenses. Imported clinical content (ranges, units, formulas) comes only from the file the platform owner supplies and must be checked by a qualified person before use.

## Formula registry (Phase B of the integration plan)
Super Admin → *Formulas*. Every automatic calculation can be registered with: id, name, panel, output code and unit, rounding, inputs (with units and alias names), the **expression** the engine runs, the formula in words, required conditions, applicable population, reference-range note, interpretation note, validation rules, limitations, source (title, https link), and **worked examples**.

| Rule | How it is enforced |
|---|---|
| Never silently changed | A version is immutable. **Revise** makes a new version (draft) and needs a change note; "nothing changed" is refused. The earlier version stays exactly as it was. |
| Validation gate | Statuses: `draft`, `source_verified` (imported, awaiting validation), `validated`, `retired`. Marking a version validated needs the **name of the qualified person**, an executable expression, at least one worked example, and every example passing in the engine. Only a validated version can be applied. |
| Imports are safe | An imported formula enters as `source_verified`. An unchanged one is left; a changed one becomes a new version; one that already has a validated version is **never touched** (reported as a conflict). Check file first; every real run is audited. |
| Applying | *Apply to master tests* (validated versions only) puts the expression on the test's output parameter, renaming the inputs to that test's own parameter codes (matched by code, alias or name). It never creates a parameter; a test with a missing input, a text output or a different existing formula is skipped and listed (tick replace to overwrite). Each changed master test becomes a new master version with the old one kept, and carries `formulaId` and `formulaVersion`. Laboratories receive it with *Update definitions from master*. |
| History | Every version, who validated it and when, who retired it and why, and every apply are kept (`labFormulas/{id}/versions/{n}` and the audit log). The collection is closed to every browser. |
| Try it | An expression can be tried with sample inputs and a patient (sex, age) without saving anything. |

Text-only formulas (no expression) can be registered for reference but cannot be validated or applied. Registering a formula is not a clinical endorsement: the content comes from whoever supplies it, and a qualified person must validate it before it reaches a report.

## Super Admin master data and usage (Phase E)
Super Admin → *Master catalogue* and *Lab usage*. All of it is Super Admin only, audited, and closed to every browser (the data lives in collections the rules deny).

| Screen | What it does |
|---|---|
| Edit master test | Name, category, subcategory, sample type, method, turnaround, description, preparation and the parameters (units, ranges, formulas) as JSON. Validated exactly like a lab edit or an import (a formula that uses itself, an unknown name or a bad range is refused). A change needs a change note, becomes a **new master version** and the old one is kept in `revisions`. The price is not edited here (use *Master prices*). Laboratories are **not** changed: they receive it with *Update definitions from master*, and a test a lab edited itself is left alone. The editor shows how many laboratories have the test. |
| Rename or merge a category | Preview first; each affected test becomes a new master version. Naming an existing category merges them. |
| Parameter library | Every parameter name across the master, how many tests use it, with which units, and how many have ranges or formulas. **Mixed units** for one name is flagged so it can be reviewed; a unit is never changed automatically. |
| Lab usage | One row per laboratory: subscription state, expiry or trial end, locked or not, orders in the last 30 days, reports issued and tests in the catalogue. **Counts only**: no patient, order, result or report content. Search, state filter, CSV download (cells beginning with `=`, `+`, `-` or `@` are neutralised for spreadsheets). The list is capped at the newest 100 and says so. |

Master test, category and parameter screens read the whole master (up to 3000 tests) on demand; they are for administrators, not for everyday lab staff.

## Doctors, expenses and the day book (Phase F)
| Screen | Who | What |
|---|---|---|
| Doctors (tab) | list: anyone who can register patients; add, edit, switch off: manager and owner | A referring-doctor list per laboratory (name, qualification, registration no., speciality, phone, clinic). A duplicate name is refused. A doctor is switched off, never deleted. |
| New order | cashier and above | *Referring doctor* picks from the list (the name is copied onto the order and the doctor id is kept), or type a name if the doctor is not listed. An unknown or switched-off doctor is refused. Orders already placed are unchanged. |
| Orders by referring doctor | those who can bill | Orders and billed amounts per doctor for a period (cancelled orders skipped; listed doctors grouped by id, typed names by normalised name). **Counts and amounts only: referral commission is not calculated or suggested**, because how a laboratory pays a referrer is its own policy and may have legal limits. |
| Expenses (tab) | record: those who can bill; cancel: manager and owner | Date (not in the future), category, amount (two decimals), paid by (cash, UPI, card, bank), paid to, reference and what it was for (required). **Never deleted**: cancelling needs a reason and the entry stays, marked, with who cancelled it. Totals ignore cancelled entries and are summed in whole paise. |
| Day book (under Collection) | those who can bill | Per day or month: billed, net received (after refunds), expenses, **result** (net received less all expenses) and **cash in hand** (net cash received less cash expenses; UPI, card and bank are not cash). |

Every list is limited to one year at a time and says when a period is too large to show fully. These collections are private to the laboratory (`labData/{id}/lab_doctors`, `lab_expenses`), closed to every browser by the rules, and every view and change is audited by id and amount (no patient details).

## Culture & sensitivity (Phase D)
Ported from the owner's KhunTest module (its pure logic is `public/js/lab-culture-core.js`; server `backend/lab-culture.js`; screens `public/js/lab-culture.js`). **No clinical numbers ship in code.**
- **Platform lists** (Super Admin → *Culture lists*; collection `labCultureRef`, closed to browsers): specimens, organisms, antibiotics. Names and classifications only. *Add the starter list* adds only what is missing (25 specimens, 20 organisms, 32 antibiotics, from KhunTest's starter lists) and never edits an existing item.
- **Per laboratory** (under the closed `labData/{id}`): its **breakpoints** (typed from the standard it follows, with the edition or year; MIC limits and/or zone limits; changes are versioned with history), its **antibiotic panels** (a list of drugs for a specimen / organism / Gram reaction; only lists, never decides), and which of its tests are **culture tests** (Culture tab, manager). Nothing is pre-filled.
- **Entering a result** (Samples & results, for a culture test): specimen, culture result, colony count, microscopy, organisms (up to 6), antibiotics (up to 40 each) with method, MIC, zone, S/I/R, grade and comment, resistance markers, comments. The server cleans the input, and **fills S/I/R only where the laboratory has a breakpoint for that exact organism + antibiotic + method**. A result the technician chose that differs from the breakpoint is kept, marked *changed* and written to the history. Open-ended MICs (`>8`, `<=8`) are interpreted only when the bound alone decides.
- **Release rules:** a specimen and a culture result are required; a growth result needs at least one named organism; no organism or antibiotic twice; every MIC valid; a result still *Pending* cannot be verified. A saved complete result needs a reason to change; an approved one is locked and an approver amends it with a reason (the approved version is kept).
- It uses the ordinary flow: sample received, then verify, approve, report. The report prints the specimen, organisms, a table of antibiotics with S/I/R marks and the legend, markers and comments; the interpretation source (standard and edition) is recorded with each automatic result. All text is escaped. A culture test is not counted complete until its sample has a result.
- Not built: importing culture reference data beyond the starter lists (none was supplied; patient culture results are never migrated), per-organism intrinsic-resistance rules, and any automatic expert rules. Wording and reporting practice need review by the laboratory's qualified microbiologist.
Tests: `test/lab-culture-core.test.mjs` (8), `test/lab-culture-api.test.mjs` (4).

## Performance notes (Phase G)
What was checked and what changed. Timings below are of this application's own code against an in-memory stand-in for Firestore (so they show the code is cheap, not the network latency of the real database).

| Area | Finding | Action |
|---|---|---|
| Reads per request | Every list route is already bounded (`limit`) or keyed by one patient or one order (a handful of documents). One unbounded read existed (reading a laboratory's whole catalogue during an import). | Bounded at 5000. |
| Master catalogue screens | The Super Admin master list, summary, parameter library and a laboratory's Price list status each re-read the whole master (about 700 documents) on every open or keystroke. | They share one **short-lived read-only copy** (30 s; `LAB_MASTER_CACHE_MS=0` turns it off). Anything that plans a write (import, price change, formula apply, adopt) always reads fresh, and every write to the master or formula registry drops the copy at its start and end. |
| Order and report pages | The test picker shows at most 40 matches; the catalogue and price list are paged; a printed report reads one stored document and renders in the browser. | No change needed. |
| Live catalogue listener | The laboratory page listens to the laboratory's test list (about 700 small documents, read once per page open). | Left as it is: the cost is small and it keeps the order screen instant. Revisit if a laboratory grows past a few thousand tests. |
| Indexes | The new queries use single-field ranges (`date >= from and date <= to`), which need no composite index. | None added. |

With a 700-test master (2100 parameters) on the stand-in: import 54 ms, master list page 26 ms, summary 23 ms, parameter library 18 ms. The test asserts only generous limits (so it is not flaky) and prints the numbers.

## Not built
Printed-report wording has not had legal or clinical review; the laboratory is responsible for its own report content. Analyzer integration; report sharing/WhatsApp; patient login; multi-branch collection centres; referral-doctor commissions; reagent and stock; credit accounts for corporate clients; barcode/label printing (the Bridge can print slips, but this app is not wired to it yet).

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
