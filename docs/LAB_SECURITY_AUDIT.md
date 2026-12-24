# Laboratory: security and performance audit

Scope: `backend/lab.js`, the laboratory parts of `backend/platform.js` and `backend/superadmin.js`, `firestore.rules`, and the laboratory pages. Method: code review plus automated checks that stay in CI (`test/lab-security-audit.test.mjs`, the API tests and the rules tests). This is a self-review, not an independent penetration test; arrange one before handling real patients at scale.

## Findings and status
| # | Area | Finding | Status |
|---|---|---|---|
| 1 | Tenant isolation | Records live under `labData/{businessId}/…`, closed to every browser by rules (owner and Super Admin included); only the backend reads them, after resolving the caller's membership. A non-member gets 404. | Verified by rules tests and API tests |
| 2 | Super Admin | No route opens a patient, order, result or report. Usage is aggregate counts. The audit test fails if the Super Admin laboratory code references a record collection. | Verified |
| 3 | Authorisation | Every route is rate limited and signed-in, and checks a named permission; the only open route is the QR report check. Roles are scoped per laboratory; owner and administrator hold everything. | Enforced by a static test |
| 4 | Plan lock | Money screens and every write lock when a plan ends; only reads stay open (records, reports, export). Suspension locks all but the public QR check. | Verified |
| 5 | Public QR check | Returns laboratory name, report number, revision, issue date and current or superseded only. Tokens are 128-bit random; rate limited; `no-store`. | Verified |
| 6 | Audit log | Records ids, actions and counts, not patient names or phone numbers; patient views and exports are logged. A static test blocks personal fields in log details. | Verified |
| 7 | Secrets | No key, token or password in browser code or data files (scanned in CI). The seed script generates passwords at run time and stores none. | Verified |
| 8 | Unbounded query | The day's work list read every sample of a day with no cap. | **Fixed:** capped at 2000 with a `truncated` flag |
| 9 | Input | Names, phone numbers, ids and free text are trimmed, length-limited and validated server-side; consent is required to register a patient. | Covered by API tests |

## Not covered, needs you
- Real Firebase Auth behaviour and the live Render 401 investigation (controlled redeploy test in `docs/RELEASE.md`).
- CORS: set `CORS_STRICT` and `CORS_ORIGINS` on Render.
- Dependency advisories in the backend (8 moderate at last check) and committed `node_modules`.
- Legal review of consent and report wording (India's DPDP Act and the rules for clinical records and report signatories) and a data-retention policy.
- Backups and a restore drill (see `docs/LAB_DEPLOYMENT.md`).

## Performance notes
- Searches use indexed prefix queries with a limit; lists are capped (orders 500 a day, bills 100, dues 200, dashboard and collection report have explicit caps and say when truncated).
- The Super Admin usage view issues five aggregate counts and reads no documents.
- Nothing has been measured against real Firestore. Before launch, load a few hundred patients and orders on staging and time search, work list and dashboard (checklist item 7). If a query asks for an index, the Firebase console shows a creation link.
