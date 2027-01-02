# HMS integration plan

Status: **Phase 1 (audit) complete. Phase 2 design is in `HMS_ARCHITECTURE.md` section 4 to 6 and waits for the decisions listed there.** No HMS code has been added to the platform and the Hospital card still reads Coming Soon.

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
