# Platform foundation (Phase 2)

One owner account, many businesses, each with its own subscription.

## Model

| Concept | Where it lives | Notes |
|---|---|---|
| Business | `restaurants/{businessId}` (existing) | The `restaurants` document **is** the tenant for every product. Nothing is renamed or migrated. New fields: `productId`, `ownerUid`, `billingState`, `createdVia`. |
| Product | `public/js/products-catalog.js` | One entry per application, ₹499/month. `launched` gates creation. Only `restaurant` and `hotel` are launched. |
| Membership | `memberships/{uid}_{businessId}` | `uid, email, businessId, role, branchIds[], status, source`. Written only by the backend. A person reads their own. |
| Branch | `restaurants/{id}/branches/{branchId}` | A `main` branch is created with every new business. Existing businesses count as one branch. |
| Staff record (legacy) | `restaurants/{id}/users/{emailKey}` | Still what the dashboards and Firestore rules recognise. Adding a member through the API writes it too. |
| Subscription | `subscriptions` (existing), keyed by `businessId` | One per business, so two businesses cost 2 × ₹499. A new business starts as `subscriptionStatus: "expired"`, `billingState: "awaiting_first_payment"`, which every existing gate treats as "go to renew.html". |
| Roles | `public/js/rbac.js` | owner, admin, manager, cashier, kitchen, waiter, staff. Platform actions only; product screens keep their own permission maps. |

Isolation is structural (all data is under `restaurants/{id}`) and enforced on every call: the backend re-derives the caller's role from the database and answers 404 for both "no such business" and "not yours".

## API (`/api/platform`, Firebase ID token required)

| Route | Needs | Does |
|---|---|---|
| `GET /me/businesses` | signed in | Every business the caller owns, belongs to via membership, or belongs to via a legacy staff record. |
| `POST /businesses` | signed in | Creates a business for a **launched** product; caller becomes owner. Max 25 per owner. |
| `GET/POST /businesses/:id/branches` | `business.view` / `branches.manage` | A branch-limited member sees only their branches. |
| `GET/POST /businesses/:id/members`, `DELETE .../members/:uid` | `members.manage` | Add an **existing** account by e-mail with a role and optional branches; remove revokes access. Only the owner can add or remove an admin. |
| `POST /admin/backfill-memberships` | super admin | Creates missing memberships from `adminUid` and legacy staff records. Dry run unless `{"dryRun": false}`. Never overwrites. |

All writes are audit-logged to `auditLogs` (`source: "platform-api"`).

## Owner portal

`/public/my-businesses.html`: sign in or create an account, see every business as a card (name, application, subscription status, valid until, branches, role), **Open Dashboard**, **Manage Subscription**, **Add business**. Opening a business writes the same local session `login.js` writes, for the business the owner chose, so one login can open any of their businesses. It does not replace `admin-login.html`; staff logins are unchanged.

## Rollout

1. Merge and deploy the backend.
2. Deploy rules + indexes with the "Deploy Firestore rules" workflow (adds `memberships`, `branches`, and a collection-group index on `users.uid`; the index takes a few minutes to build and `/me/businesses` for legacy staff needs it).
3. Publish the site.
4. Optional: as a super admin, `POST /api/platform/admin/backfill-memberships` with `{}` (dry run) and review, then `{"dryRun": false}`. Not required for existing owners to see their businesses.

Rollback: revert the commit and redeploy. No existing document is modified; created businesses and memberships are additive.

## Not in this phase

Per-business subscription catalogue per product (the existing single plan is used), staff invitations for people without an account, RFID/branch-scoped screens inside each product, website product pages (Phase 3), Super Admin product management (Phase 5), App Check.
