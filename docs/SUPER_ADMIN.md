# Super Admin platform console (Phase 5)

Page: `/super-admin-platform.html` (linked from the existing Super Admin
dashboard). API: `/api/superadmin/*`, every route behind the server-side
`verifySuperAdmin` check (a `superAdmins/{uid}` document, as before). The
browser page is only a convenience: signed-out users get 401, ordinary owners
403, a disabled super admin 403 (all tested).

## What it does
| Area | Behaviour |
|---|---|
| Overview | Counts across all businesses: by type, active, expiring in 7 days, awaiting first payment, suspended, staging, new in 30 days. Scans the first 2,000 businesses and says so if there are more |
| Businesses | Search, filter by type and state. Name, id, city, subscription state and expiry, suspension reason. No owner email or phone is returned |
| Suspend / reactivate | Reason required. Sets `status: "suspended"`, which every existing gate and every industry API already treats as locked (402); nothing is deleted, and reactivation restores the previous status. A super admin cannot suspend a business they own. Both are audited |
| Company details | Legal name, brand, tagline, website, GSTIN, PAN, CIN, TAN, address, emails, phone. Formats validated (GSTIN must contain the PAN). Saved to `platformSettings/company` with a numbered history of before/after and an audit entry. Public read at `GET /api/platform/company` (five-minute cache, company fields only) |
| Products & staging | See below |
| Audit log | One business's entries or the platform's own, newest first |

## How company edits reach the website
1. **Saved in the console** -> stored, versioned, audited.
2. **Live within minutes**: `public/js/company-live.js` (loaded by the company block on every page) replaces the text of elements marked `data-co` in footers and the About/Contact tables. It writes `textContent` only, caches for five minutes, and leaves the built text alone if the request fails or nothing was ever saved.
3. **Static copy and SEO**: crawlers and the JSON-LD schema use the built copy. Run `npm run sync:company` (fetches the saved details, validates, rewrites `content/company.json`) then `npm run predeploy` and deploy. Until then the live and static copies can differ.

## Staging: testing an unlaunched product on real data, without launching it
Public launch is still a code change (`launched: true` in the catalogue) made
after a product's staging checklist passes. To run that checklist, a super
admin switches **staging** on for a product (only products with an application
built; launched ones need none), then creates a business of that product from
the console. It is marked `staging: true`, active for 30 days with no payment,
and only a super admin can create one: ordinary accounts still get "not
available yet".

## What this is NOT
- It does not launch products publicly, and nothing here changes marketing pages.
- It does not replace the existing billing/plans dashboard (`super-admin-dashboard.html`). **That dashboard's "company settings" panel stores values in the browser's localStorage and affects nothing real**: use the console's Company details instead. Its hard-coded plan prices are also out of date versus the per-business model.
- No user management, support tickets, refunds, impersonation or bulk actions.

## Tests
`test/company-core.test.mjs` (5), `test/superadmin-api.test.mjs` (11, real backend), `test/company-live.test.mjs` (7, includes running the updater in a sandbox), 1 rules test (`platformSettings` is closed to every browser), browser smoke run of the console and of a live company update on the About page.

## Staging checklist (not done yet)
1. Deploy the backend, then the rules (adds `platformSettings`, closed).
2. Sign in as the real super admin; confirm Overview matches the Firebase console's business count.
3. Suspend a throwaway business: its staff get the "subscription is not active" message in every app; reactivate: access returns.
4. Edit a company detail; reload a public page and confirm it changes within five minutes; run `npm run sync:company` and confirm `content/company.json` updates.
5. Enable staging for pharmacy, create a staging business, run the pharmacy staging checklist in `docs/PHARMACY.md`.
6. Confirm an ordinary owner account cannot call any `/api/superadmin` route.


## Business categories hub (platform console, first tab)
One screen for every business category (restaurant, hotel, laboratory, hospital, pharmacy, school, retail, photography, salon, gym). Each card shows whether the category is on sale, how many businesses it has (total, active, suspended, demo), the plans that apply to it (from Billing & plans; the list price is shown when none exists) and four actions:
- **Add business**: creates a business for an owner who already has a SCAN2PLATE sign-in (`POST /api/superadmin/businesses/add`). It never creates a login for a real person or sets a password. The owner pays first, or you give a free trial of 1 to 60 days. A category that is not on sale can be added only while staging is on for it (Products & staging tab). Uses the same creation code as the owner portal (`backend/business-create.js`).
- **Demo account** (`POST /api/superadmin/demo`): a fictional business with one sign-in per role (restaurant: owner, manager, cashier, kitchen, waiter; hotel: owner, hotel manager, front desk cashier, housekeeping; laboratory: owner, front desk, technician, pathologist, lab manager; every other category: owner, manager, cashier, staff). Sign-ins use the reserved `example.com` domain, so they cannot receive mail. Passwords are generated on the server, shown once in the console and are never stored or logged; the response is not cacheable. The trial ends after 14 days, at most ten demos can be live at once, and each creation is in the audit log without credentials. These are real sign-ins in the project the backend uses: use them on staging, and suspend a demo when you are finished.
- **View**: opens the Businesses tab filtered to that category.
- **Plans**: opens Billing & plans (the existing plans, subscriptions, offers, reports and support console, unchanged).

All earlier tabs (Overview, Businesses, Laboratories, Company details, Products & staging, Invoices, Audit log) and the whole Billing & plans console are unchanged. The old "Add Restaurant" page now links to the category hub.
