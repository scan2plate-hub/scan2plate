# HMS integration plan

Status: **Option B approved by the owner. Slice 1 (roles and permissions) built; slices 2 to 10 not started.** Phase 1 (audit) complete. Phase 2 design is in `HMS_ARCHITECTURE.md` section 4 to 6 and waits for the decisions listed there.** No HMS code has been added to the platform and the Hospital card still reads Coming Soon.

## Phases

| Phase | Output | Status |
|---|---|---|
| 1 Code audit | `HMS_FEATURE_AUDIT.md`, `HMS_ARCHITECTURE.md` | done |
| 2 Integration design | decisions in `HMS_ARCHITECTURE.md` section 6; then `HMS_DATABASE_SCHEMA.md`, `HMS_API_DOCUMENTATION.md`, `HMS_SECURITY.md` | waiting for the decisions |
| 3 to 5 Build in slices | slices 1 to 10 in `HMS_ARCHITECTURE.md` section 5 | not started |
| 6 Security and tests | tenant-isolation, role, subscription and regression tests; `HMS_TEST_REPORT.md` | not started |
| 7 Staging | separate Render service and separate Firebase project, demo hospital | not started |
| 8 Production | backup, rules deploy, release, verify restaurant/hotel/lab, flip `launched` | not started |

## Rules carried through every slice

Existing restaurant, hotel, laboratory and the hospital front office keep working, proven by their existing tests running unchanged; no patient data in logs or audit entries (ids only); no secrets in the repository; every route on the access chain; every slice has tests before it counts as done; no production deploy without the owner's explicit go-ahead.

## Slice 1: hospital roles and permissions (built)

- A membership of a hospital business may carry a `hospitalRole`: receptionist, doctor, nurse, accountant, pharmacist, lab technician, hospital manager. It is stored beside a platform role (`HOSPITAL_BASE_ROLE`), exactly as laboratory roles are, so existing rules and screens keep recognising the person. Owner and admin are unchanged.
- New permissions: `hospital.view`, `hospital.clinical`, `hospital.consult`, `hospital.nursing`, `hospital.pharmacy`, `hospital.reports` (beside the existing `register`, `bill`, `manage`, `void`). Hospital manager deliberately has no clinical permission. Owner and admin hold clinical permissions and every read is audited.
- Enforced on the server: `backend/hospital.js` guard uses `hospitalCan`. Reads now need `hospital.view`; the queue status route accepts register or consult (a doctor can move the queue but not book). The audit log records the hospital role.
- A person with no hospital role keeps exactly what they had. Team tab on the hospital page (owner and admin) adds people through the existing member route.
- Not yet used: clinical, nursing, pharmacy and reports permissions gate nothing until slices 2 to 8 add their routes.
- Tests: `test/hospital-roles.test.mjs` (8). Existing hospital, platform and laboratory tests pass unchanged.
