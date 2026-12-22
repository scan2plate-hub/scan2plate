# Photography / wedding studio application (Phase 4)

Status: **built and tested, not yet offered for sale.** `photography` in
`public/js/products-catalog.js` keeps `launched: false`. Flip it only after the
staging checklist passes on the real Firebase project, then rebuild
(`npm run build:products && npm run build:chrome && npm run build:schema &&
npm run sync:copies && npm run build:sitemap && npm run stamp:cache`).

## What it does
A booking moves **enquiry → confirmed → shot → delivered** (or cancelled).

| Area | Behaviour |
|---|---|
| Packages | Name, GST-inclusive price, GST % (default 18), SAC 998383, what is included, on/off. Editing never changes bookings already quoted |
| Photographers | Name, optional phone, on/off |
| Booking | Client name, 10-digit phone, event type, date (not in the past), time, venue, package, team, discount (cashier cap 10%), notes. **Price and GST come from the package on the server**, never from the browser |
| Editing | An enquiry can change anything. After confirmation package, discount, team and date are fixed (reschedule or cancel instead); the total can never fall below what is already paid |
| Confirm | Needs at least one photographer, a future event date and an advance payment (a manager may confirm without one). **Reserves each photographer for that date** with a lock document written in the same transaction that checks for a clash: a second booking for the same person and day is refused, naming them. A refused confirmation changes nothing |
| Reschedule | Enquiry or confirmed. Re-checks every photographer on the new date, moves the locks, frees the old day, remembers the old date |
| Payments | Advance, instalments, final. Cash/UPI/card, receipt `PR/<FY>/00001`, never more than the balance, none on cancelled bookings. Receipts say "Payment receipt, not a tax invoice" |
| Progress | `shot` only on or after the event date; `delivered` needs the balance paid, unless a manager overrides with a reason (recorded as `deliveredWithBalance`). Delivered is final; the balance can still be collected |
| Cancel | Manager+, reason required; frees the date; records `refundDue` = what was paid. Refused once a GST invoice exists (that needs a credit note via the accountant) |
| GST invoice | Issued once per booking, from confirmation on, gap-free `PH/<FY>/00001`; asking again returns the same number. Total / taxable / CGST / SGST from the quoted totals |
| Screens | Bookings (KPIs, filters, per-row actions by permission), upcoming shoots, payments with daily totals, packages and team |

## Where the rules live
`public/js/photo-core.js` -> `backend/photography.js`
(`/api/photography/:businessId`) -> `public/photography.html`,
`public/js/photography.js`. Rules: staff read `photo_*`; only the backend
writes. Permissions: `photo.book` and `photo.collect` (cashier, manager, admin,
owner), `photo.manage` (manager, admin, owner). Locked subscription returns 402.

## Tests
`test/photo-core.test.mjs` (3), `test/photography-api.test.mjs` (12, real
backend with stubbed Firebase), 1 rules test, headless-browser smoke run
(cashier sees no Cancel or Packages tab, booking and payment payloads, receipt,
no HTML injection from a client name).

## Staging checklist (not done yet)
1. Deploy backend, then rules.
2. Create a studio through the portal; add packages and photographers; create, confirm, reschedule, take payments, mark shot and delivered, issue an invoice, cancel.
3. **Two staff confirming two different bookings for the same photographer and date at the same moment: exactly one succeeds.** The in-memory test stub cannot prove this.
4. **Two staff taking the final payment on the same booking at once: total paid never exceeds the total.**
5. A cashier gets 403 on packages, team and cancel.
6. Have your CA confirm the GST rate, SAC code and invoice layout, and how advance receipts should be treated for GST. No compliance claim is made.

## Not built yet
Photo or album delivery and galleries, client portal, contracts and e-sign,
equipment inventory, per-photographer payouts, multi-day events, add-on
services, refunds and credit notes, SMS/WhatsApp reminders, lead sources and
follow-ups, expenses. None appear in the UI.
