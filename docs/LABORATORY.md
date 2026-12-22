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
Audit entries hold record ids and amounts only, never a patient's name or phone. Patient and order records are readable by every staff member of the business (no per-role restriction on reading); reads are not audited. No consent, retention or deletion workflow exists. Treat this as business records, not as a medical record system.

## Not built
Result entry and reports; analyzer integration; report sharing/WhatsApp; patient login; multi-branch collection centres; referral-doctor commissions; reagent and stock; refunds; credit accounts for corporate clients; barcode/label printing (the Bridge can print slips, but this app is not wired to it yet).

## Tests
`test/lab-core.test.mjs` (8), `test/lab-api.test.mjs` (15, real backend), one rules test, browser smoke run.

## Staging checklist (not done)
1. Enable staging for **laboratory** in the Super Admin console and create a staging business.
2. Add 5 real tests; register two patients; place an order with two tests, part-pay it, collect the rest from the *Billing & dues* tab, print the bill.
3. Two cashiers register orders at the same time: sample and bill numbers must differ, with no gaps.
4. Move one order through every status as a technician; cancel another as a manager and check the refund warning.
5. Check the sample numbers restart at 001 the next day and bill numbers continue.
6. As a waiter, confirm no access. Expire the subscription, confirm the app locks.
7. Have the lab's accountant confirm the GST treatment and SAC code before pricing anything.
