# Pharmacy application (Phase 4, first industry app)

Status: **built and tested, not yet offered for sale.** `pharmacy` in
`public/js/products-catalog.js` has `launched: false`, so the public pages say
"Coming soon" and the owner portal will not create pharmacy businesses. Flip it
(then run `npm run build:products && npm run build:chrome && npm run build:schema
&& npm run sync:copies && npm run build:sitemap && npm run stamp:cache`) only
after the staging checks below pass on the real Firebase project.

## What it does
| Area | Behaviour |
|---|---|
| Catalogue | Name, generic, manufacturer, strength, pack, HSN, MRP (GST-inclusive), GST 0/5/12/18/28, schedule (OTC/H/H1/X), barcode (unique), reorder level |
| Receive stock | Supplier delivery -> one **batch** per line (batch no, expiry, qty, cost, MRP). Expired batches are refused. Raises `totalStock` |
| Billing | Barcode or name search, cart, bill discount, cash/UPI/card/credit, customer, prescription details. **FEFO**: earliest-expiry unexpired batch is sold first. Expired stock is never sold. Oversell refused |
| Invoice | Sequential `PH/<financial-year>/00001` per business per FY (gap-free), GSTIN, drug licence, per-line batch and expiry, taxable value, CGST/SGST, round-off. Printable |
| Void | Manager/owner only, reason required, restores the same batches once |
| Alerts | Expired, expiring within 60 days, low stock |
| Sales | Today's bills, sales, GST, credit due, estimated profit (taxable value - purchase cost) |

## Where the rules live
* `public/js/pharmacy-core.js` - pure functions (dates, FEFO, GST, totals, validation). Used by the server and by the screen's preview.
* `backend/pharmacy.js` - `/api/pharmacy/:businessId/...`. Every stock-changing write runs in a Firestore transaction; **prices, GST and totals are recomputed from the database**, the browser's numbers are ignored.
* `backend/access.js` - shared "who is this person in this business" (owner / membership / legacy staff record). Platform and pharmacy both use it.
* `firestore.rules` - staff may **read** `pharmacy_*`; they cannot write. The business owner can still write directly (the existing owner catch-all) - the same trust as for every other collection.
* `public/pharmacy.html`, `public/js/pharmacy.js`, `public/css/counter-app.css (shared with retail)` - the dashboard.

## Permissions (`public/js/rbac.js`)
owner/admin/manager: sell, manage stock, void. cashier: sell only (discount cap 10%). Everyone else: nothing.
Every call also needs: signed in, member of the business, business is a pharmacy, subscription not locked (402).

## Tests
`test/pharmacy-core.test.mjs` (10), `test/pharmacy-api.test.mjs` (13, real backend with stubbed Firebase), 2 rules tests, plus a headless-browser smoke run (stubbed Firebase): search, barcode, quantity clamp to unexpired stock, discount totals, Rx fields, invoice, alerts, no HTML injection from medicine names.

## Staging checklist before launch (real Firebase, not done yet)
1. Deploy backend, then rules (`npm run deploy:firestore` workflow).
2. Create a pharmacy business (set `launched` locally or write the doc), add a medicine, receive a batch, sell it, print, void it.
3. Two cashiers selling the last unit at the same time: exactly one succeeds (transactions).
4. Cashier account: no Receive stock tab; API returns 403 for stock/void.
5. Have a pharmacist/CA review the invoice layout against GST and Drugs & Cosmetics Rules requirements. **This build does not claim legal compliance.**

## Not built yet (deliberately)
Returns against a bill (use Void for now), customer ledger/credit collection, purchase returns, H1 register export, supplier payments, barcode label printing, multi-branch stock, SMS reminders, offline billing. None of these are shown in the UI.
