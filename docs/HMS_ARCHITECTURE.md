# HMS architecture, comparison and recommendation (Phase 1)

Companion to `HMS_FEATURE_AUDIT.md`. Nothing in production was changed to produce this.

## 1. The two systems side by side

| | Existing HMS (`swatisofttechlabs`) | SCAN2PLATE (this repo) |
|---|---|---|
| Brand / product | Swati Tech Solutions, white-label **laboratory** platform with a hospital panel added | SCAN2PLATE, multi-industry SaaS |
| Firebase project | its own (`swatisofttechlabs`) | `scan2serve-23bf6` |
| Tenant key | `labId`, data under `/labs/{labId}/...` | `businessId`; restaurant/hotel under `restaurants/{id}/...` |
| How the browser reaches data | **directly to Firestore**, guarded by rules (1,335 lines) | restaurant/hotel: rules; **laboratory and hospital front office: browser has no access, every read and write goes through `/api/...` with token, membership, role, subscription lock, audit** |
| Roles | hospital roles (doctor, nurse, front_desk, ...) plus lab roles | `owner, admin, manager, cashier, staff` with a permission matrix (`rbac.js`) |
| Plans | Firestore `plans`, module flags, lab Rs 999 / hospital tiers | one Rs 499 per business per month, GST-inclusive |
| Payments | Razorpay one-off orders | Razorpay orders plus verified webhook, idempotent, GST tax invoices, gap-free numbering |
| Super Admin | separate admin site | platform console, integrated with My Businesses |
| Hosting | Firebase Hosting + Cloud Functions or Render | GitHub Pages + Render |
| Tests | 1,032 + 60 + 135 | 1,000+ unit/API tests, 81 rules tests |

## 2. What SCAN2PLATE already has for hospitals

`launched: false` in `public/js/products-catalog.js` is why the card reads "Coming Soon". Behind it already sit:
`public/hospital.html`, `public/js/hospital.js`, `public/js/hospital-core.js`, `backend/hospital.js` (326 lines): patient registration with UHID, doctors with fee and daily limit, OPD visits with token, consultation fee receipts, void, patient export and erase. Patient data sits in `hospitalData/{businessId}/...` which the rules close to every browser. It accepts **no clinical data by design**.

So the integration is not "add a hospital product from nothing". It is "extend a working, privacy-first front office into the much larger HMS".

## 3. The architectural conflict

The existing HMS lets a signed-in staff browser read and write patient documents directly in Firestore. SCAN2PLATE deliberately does the opposite for laboratories and hospital patients, because a rule that grants the business owner a wildcard under their business path cannot be denied lower down, and because browser-direct reads cannot be limited and logged per read.

Those two models cannot both hold for the same patient data. The brief says: enforce tenant isolation in backend services, do not expose patient records through publicly accessible collections, audit every access. That points to the SCAN2PLATE model.

## 4. Options

**A. Run the HMS as it is on its own Firebase project and link the two with single sign-on.**
Fastest to show, worst to own: two identities, two billing systems, two admin consoles, a second set of rules, the browser-direct patient model stays. Rejected: the brief says one identity, one subscription system.

**B. Port the HMS into SCAN2PLATE behind the API (recommended).**
Keep what is valuable and independent of the database: the pure calculation modules and their tests (`calc.js`, `hr-calc.js`, `reports-calc.js`, `mrd-calc.js`, `radiology-calc.js`, `removals-calc.js`, IDs, print templates), the workflows and the screens' layout. Replace the Firestore-direct data modules with server routes under `/api/hospital/:businessId/...` on the existing access chain, data under the closed `hospitalData/{businessId}/...`. Roles are added to the existing matrix. Subscription, payment, invoices, My Businesses and Super Admin are used as they are.
Cost: the data modules (about 5,000 lines) become route handlers, and the 18 screens change their calls from the Firestore SDK to `fetch`. Done in slices, each with its tests, this is a multi-week build, and the existing front office keeps working at every step.

**C. Move the HMS data layer into the SCAN2PLATE Firebase project unchanged and merge the rules.**
Smaller rewrite, but it keeps browser-direct reads of patient records, doubles the rules surface, and pulls the HMS `labId` model into a project that uses `businessId`. Rejected for patient data.

## 5. Recommended target

```
scan2plate.com (existing login, products, pricing, checkout, My Businesses)
   -> business type "hospital" (existing)  -> payment verified by webhook -> business + subscription
   -> hospital workspace (HMS screens, new modules gated by plan)
   -> /api/hospital/:businessId/*  token -> membership -> role permission -> subscription lock -> audit
   -> Firestore hospitalData/{businessId}/...   (closed to all browsers; Admin SDK only)
   -> documents: object storage, see open decision 3
Super Admin: Hospitals tab in the platform console; no clinical read without an audited support grant.
```

Slices, in order (each ends with tests green, front office untouched):
1. Foundation: roles and permissions, module flags, audit shape, patient master extended (no new store).
2. Clinical OPD: consultation notes, prescription, print.
3. Beds, wards, IPD admission, transfer, discharge (transactional bed allocation).
4. Billing: tariffs, IPD running bill, deposits, partial payments, receipts.
5. Pharmacy and store.
6. Lab link (consent-based) and radiology.
7. Nursing, emergency, OT.
8. Staff/HR, MRD, reports with CSV and PDF export.
9. Patient portal, documents, backups, monitoring.
10. Demo hospital, staging test, launch checklist, flip `launched: true`.

## 6. Open decisions (block Phase 3)

1. **Approve option B?** It is a breaking change to the HMS's data model, so I have stopped here rather than start it.
2. **Does `swatisofttechlabs` hold any real hospital or patient data today?** The phase reports say the rules were never deployed, which suggests none. If there is any, a migration is needed; if not, none is.
3. **Where do patient documents live?** Firebase Storage needs the Blaze plan; Cloudflare R2 is reachable from the Render backend. Either is possible; the choice is about cost and access control, not capability.
4. **Price.** The platform is Rs 499 per business, GST-inclusive. A hospital at Rs 499 is very low for the scope; the HMS repo planned tiers. Decide whether hospital is one plan or tiered.
5. **Brand.** The HMS screens carry the Swati Tech brand; SCAN2PLATE screens use orange/black/green/white.

## 7. Risks recorded now

Patient data is the most sensitive data the platform will hold. Before go-live: a qualified clinician reviews every clinical template and drug/dose field; a DPDP review (consent, retention, erase, breach process) by a qualified adviser; Firestore backups and a restore test on a copy; a penetration test of the API. None of this can be claimed complete from code alone, and **ABDM is not integrated and will not be described as such**.
