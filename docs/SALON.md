# Salon / beauty parlour application (Phase 4)

Status: **built and tested, not yet offered for sale.** `salon` in
`public/js/products-catalog.js` keeps `launched: false`. Flip it only after the
staging checklist passes on the real Firebase project, then rebuild
(`npm run build:products && npm run build:chrome && npm run build:schema &&
npm run sync:copies && npm run build:sitemap && npm run stamp:cache`).

## Existing salon businesses are not touched
A generic `salon` business type already existed. Its record keeps opening the
dashboard it opens today. Only businesses **created through the owner portal as
the Salon application** (they carry `productId: "salon"`) open `salon.html`,
from the portal and from staff login. The new module ids are added to the type
without removing any.

## What it does
| Area | Behaviour |
|---|---|
| Services | Name, category, duration (multiple of 5 min), GST-inclusive price, GST %, on/off |
| Stylists | Name, phone, commission % of the pre-GST value, available/not |
| Hours | Opening and closing time (default 10:00-20:00), manager+ |
| Appointments | Customer name and phone, stylist, date, services; end time = sum of durations; **no double booking per stylist** (back-to-back is allowed); inside opening hours; not in the past; slot picker shows only free starts |
| Change | Move (re-checked, ignores itself), cancel (reason), no-show; each frees the slot |
| Checkout | From an appointment (its services and stylist by default, add or change lines) or a walk-in (stylist per line). Prices from the database, GST split, discount, cash/UPI/card/credit, invoice `SL/<FY>/00001` |
| Commission | Per line: stylist's % of the taxable value, stored on the bill so later rate changes do not rewrite history; daily total per stylist on the Sales tab |
| Void | Manager+, reason, reopens the appointment for billing again |

## Where the rules live
`public/js/salon-core.js` (time, overlap, free slots, validation, commission) ->
`backend/salon.js` (`/api/salon/:businessId`) -> `public/salon.html`,
`public/js/salon.js`. Money/GST maths come from `billing-core.js`.
Double booking is stopped inside a transaction that reads and writes a
per-stylist-per-day lock document (`salon_locks`), which clients cannot read.
Rules: staff read `salon_*`; only the backend (and the owner) writes.
Permissions: `salon.book` and `salon.sell` (cashier too, 10% discount cap),
`salon.manage` and `salon.void` (manager, admin, owner).

## Tests
`test/salon-core.test.mjs` (7), `test/salon-api.test.mjs` (12, real backend,
stubbed Firebase), 1 rules test, headless-browser smoke run (stubbed Firebase):
day list, free-slot picker excluding a booked window, booking payload, billing
from an appointment, invoice, cashier cannot see catalogue tabs, no HTML
injection. `RATE_LIMIT_SCALE` (env) multiplies rate limits for test runs.

## Staging checklist (not done yet)
1. Deploy backend, then rules.
2. Create a salon business through the portal; add services, two stylists; book, move, cancel; bill an appointment; bill a walk-in; void.
3. **Two receptionists booking the same stylist and slot at the same moment: exactly one succeeds.** The test stub cannot prove this; only real Firestore can.
4. Cashier: no Services or Stylists tabs; API returns 403 for catalogue, settings and void.
5. Have your CA confirm GST rates (entered per service) and the invoice layout. No compliance claim is made.

## Not built yet
Customer history and rewards, packages/memberships, product retail at the chair, SMS or WhatsApp reminders, online booking page for customers, per-stylist leave and shifts, tips, split payments, multi-branch. None appear in the UI.
