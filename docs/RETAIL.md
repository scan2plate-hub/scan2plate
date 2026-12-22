# Retail / clothing store application (Phase 4)

Status: **built and tested, not yet offered for sale.** `retail` in
`public/js/products-catalog.js` keeps `launched: false`; flip it only after the
staging checklist below passes on the real Firebase project, then rebuild
(`npm run build:products && npm run build:chrome && npm run build:schema &&
npm run sync:copies && npm run build:sitemap && npm run stamp:cache`).

## What it does
| Area | Behaviour |
|---|---|
| Products | A product has **variants** (size/colour), each with its own SKU (unique store-wide), optional barcode (unique), GST-inclusive price, cost, reorder level and stock. GST rate is set per product by the owner; **apparel GST slabs are not hard-coded** because they change |
| Receive stock | Supplier delivery raises variant stock and records latest cost. A bad line rejects the whole delivery |
| Stock corrections | +/- with a mandatory reason, never below zero, audited |
| Billing | Search by name/SKU/barcode, cart, bill discount, cash/UPI/card/credit, customer. Price, GST and totals are recomputed on the server; oversell refused |
| Invoice | Sequential `RT/<FY>/00001`, GSTIN, per-line GST, CGST/SGST, round-off, printable |
| Returns | Manager/owner. Partial returns against a bill within 30 days, refund = the customer's share of what was actually paid, credit note `CN/<FY>/00001`, optional restock (untick for damaged goods), cumulative limit per line |
| Void | Manager/owner, reason required, restores stock once; refused if anything was already returned |
| Low stock / sales | Variants at or below reorder level; today's bills, sales, refunds, GST, credit due, estimated profit |

## Where the rules live
`public/js/billing-core.js` (money, FY, GST, totals; shared with pharmacy) ->
`public/js/retail-core.js` (validation, variants, refunds) -> `backend/retail.js`
(`/api/retail/:businessId`, transactional) -> `public/retail.html`,
`public/js/retail.js`, `public/css/counter-app.css`.
Rules: staff may read `retail_*`; only the backend (and the owner, via the
existing owner rule) writes. Permissions: `retail.sell` (cashier too, discount
cap 10%), `retail.stock` and `retail.void` (manager, admin, owner).

## Tests
`test/retail-core.test.mjs` (5), `test/retail-api.test.mjs` (12, real backend,
stubbed Firebase), 1 rules test, headless-browser smoke run (stubbed Firebase):
barcode scan, quantity clamp, totals, sale payload, invoice, return flow, edit
form, low-stock list, no HTML injection.

## Staging checklist (not done yet)
1. Deploy backend, then rules.
2. Create a retail business; add a product with 3 variants; receive stock; sell; print; return one unit; void another bill.
3. Two cashiers selling the last unit at once: exactly one succeeds.
4. Cashier: no Receive stock tab, no void/return; API returns 403.
5. Have your CA confirm the GST rates you enter per product and the invoice and credit-note layout. No compliance claim is made.

## Not built yet
Exchanges as a single transaction (return + new sale), customer credit ledger,
loyalty/coupons, purchase returns, barcode label printing, multi-branch stock,
offline billing, e-invoicing. None appear in the UI.
