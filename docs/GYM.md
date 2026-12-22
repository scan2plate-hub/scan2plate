# Gym / fitness centre application (Phase 4)

Status: **built and tested, not yet offered for sale.** `gym` in
`public/js/products-catalog.js` keeps `launched: false`. Flip it only after the
staging checklist passes on the real Firebase project, then rebuild
(`npm run build:products && npm run build:chrome && npm run build:schema &&
npm run sync:copies && npm run build:sitemap && npm run stamp:cache`).

## What it does
| Area | Behaviour |
|---|---|
| Plans | Name, duration in days, GST-inclusive price, GST %, on/off. Editing a plan never changes memberships already sold |
| Members | Registered with name, 10-digit phone (unique), optional gender/DOB/emergency contact/notes; sequential member code `M00001`. Plan and dates can **only** be changed by selling, freezing or voiding, never by the member form |
| Sell / renew | Price, GST and dates computed on the server. Renewing while covered starts the day after the current end (no lost days); after expiry it starts today (no back-dating; up to 60 days ahead allowed). Invoice `GM/<FY>/00001`, cashier discount cap 10% |
| Check-in | By member code or phone. Allowed only when the membership is active or expiring; refused with the reason when expired, frozen, not started, no plan or switched off. One check-in per member per day (repeat scans are recognised, not duplicated); refused attempts record nothing |
| Freeze | Manager+, 1-90 days, reason required, extends the end date by the same days and blocks entry meanwhile; unfreeze returns unused days |
| Void | Manager+, reason required. Restores the previous membership, only for the member's latest sale and only if the membership was not changed since (e.g. frozen) |
| Screens | Check-in desk with green/amber/red result, today's list; members with status filter and an "expiring or expired" count; plans; invoices with KPIs |

## Where the rules live
`public/js/gym-core.js` (dates, renewal start, status, check-in decision,
validation) -> `backend/gym.js` (`/api/gym/:businessId`, transactional) ->
`public/gym.html`, `public/js/gym.js`. Money/GST from `billing-core.js`.
Rules: staff read `gym_*`; only the backend (and the owner) writes. A day's
check-in has the deterministic id `<memberId>_<date>`.
Permissions: `gym.checkin` and `gym.sell` (cashier too), `gym.manage` and
`gym.void` (manager, admin, owner). Locked subscription returns 402.

## Tests
`test/gym-core.test.mjs` (6), `test/gym-api.test.mjs` (11, real backend with
stubbed Firebase), 1 rules test, headless-browser smoke run (stubbed Firebase):
check-in by code and by phone, expiring (amber) and refused (red) results,
member filter and count, renewal summary and payload, invoice, cashier cannot
see the Plans tab, no HTML injection from a member name.

## Staging checklist (not done yet)
1. Deploy backend, then rules.
2. Create a gym through the portal; add plans; register members; sell, renew early, renew after expiry; check in; freeze/unfreeze; void.
3. **Two front-desk devices scanning the same member at the same moment: exactly one check-in record.** The in-memory test stub cannot prove this.
4. Cashier: no Plans tab; API returns 403 for plans, freeze, unfreeze and void.
5. Have your CA confirm the GST rate on memberships and the invoice layout. No compliance claim is made.

## Not built yet
QR/card/biometric entry hardware, trainers and class schedules, workout or
diet plans, body measurements, payment reminders by SMS/WhatsApp, partial
payments and due collection, joining fees, family/group plans, multi-branch
access. None appear in the UI.
