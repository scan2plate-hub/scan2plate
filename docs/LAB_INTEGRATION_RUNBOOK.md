# Laboratory integration: release runbook (Phases A to H)

Covers the work that brought a KhunTest-style laboratory feature set into SCAN2PLATE: master catalogue and price lists (A), formula engine and registry (B), report layouts (C), Super Admin master data and usage (E), doctors, expenses and day book (F), performance (G), the end-to-end test (H) and culture & sensitivity (D). Phase D (culture and sensitivity) is built from the KhunTest module and its starter lists (see `docs/LABORATORY.md`).
Read this with `docs/LAB_DEPLOYMENT.md` (staging, rollback layers) and `docs/RELEASE.md`.

## 1. What is proven and what is not
| Proven by automated tests (real backend code, in-memory Firebase stand-in, rules emulator) | Not proven (needs your accounts or real use) |
|---|---|
| Every route's permission check and tenant isolation; the 15-step workflow in `test/lab-workflow.test.mjs`; the Firestore rules (81 tests); imports are repeatable and create no duplicates; formulas, layouts, expenses and day book rules; counts-only Super Admin usage; no secret or patient data in the browser | Real Firestore latency and index behaviour, real Firebase tokens, Render's actual environment, a real printer and paper, the signed-in screens against live data, CORS strict mode, real-world volumes |

Nothing here claims medical correctness. **Imported formulas are `source_verified`, never validated**: a qualified person must validate each one before it reaches a report. Report wording has had no legal or clinical review.

## 2. Before you release
1. **Back up Firestore** (both the SCAN2PLATE project `scan2serve-23bf6` and, if you still need it, the KhunTest project): `gcloud firestore export gs://<bucket>/pre-lab-$(date +%F)`.
2. Confirm Render's `FIREBASE_SERVICE_ACCOUNT` points at `scan2serve-23bf6`. (If the master catalogue ever looks empty after a redeploy, check this first.)
3. Optional hardening: `CORS_STRICT=true` and `CORS_ORIGINS=https://scan2plate-hub.github.io` (add your app origins). Re-run the smoke test afterwards.
4. Optional: `LAB_MASTER_CACHE_MS` (default 30000; `0` disables the short-lived master read copy).

## 3. Order of a release (each phase is its own pull request)
1. Merge the pull request. 2. Wait about a minute, then re-run the **jekyll-gh-pages** workflow and curl-check `/`, `/products`, `/pricing`, `/lab.html`, `/super-admin-platform.html`, `/my-businesses.html` (all 200). 3. Run the **Deploy Firestore rules** workflow when the phase changed `firestore.rules` (Phases A and B did; C, E, F, G did not). 4. **Redeploy Render** (*Manual Deploy → Deploy latest commit*). 5. Check an unauthenticated call to a new route returns 401 (not 404). 6. Do the phase's check below.

| Phase | Rules change | Check after deploy |
|---|---|---|
| A master catalogue | `labMaster`, `labMasterImports` closed | Super Admin → Master catalogue totals; a lab: Price list → Add tests from master |
| B formula registry | `labFormulas` closed | Formulas tab: import, Check file counts, validate one, apply, lab Update definitions from master, enter a sample result |
| C report layouts | none | Report design → Preview → Save → issue a test report → switch layout/paper → print |
| E master data and usage | none | Lab usage tab numbers; Parameter library mixed units; edit one master test |
| F doctors, expenses | none (under closed `labData`) | Add a doctor, order with it, record and cancel an expense, Day book |
| G performance | none | Master list loads; edits show at once |
| D culture & sensitivity | `labCultureRef` closed | Super Admin → Culture lists → add the starter lists; lab: Culture tab → tick a test, add one breakpoint and one panel; enter a culture result, verify, approve, issue the report |

## 4. Moving KhunTest data (repeatable, with a reconciliation report)
The converter and its output stay **outside** the repository. Nothing patient-related is migrated.
1. Master catalogue: Super Admin → Master catalogue → choose `lab-catalogue-import.json` → **Check file** (expect `created + updated + unchanged = 677`, `failed = 0`, `duplicates = 0`) → Import. Every import writes a report (Recent imports list). Running it again changes nothing (`unchanged = 677`).
2. Formulas: Formulas tab → `formula-registry-import.json` → Check file (expect 44) → Import. Re-running reports `unchanged`; a formula that already has a validated version is never touched (`conflicts`).
3. A laboratory chooses its tests: Price list → Add tests from master. Or load a file straight into one laboratory with Test catalogue → Import tests.
4. Reconcile: KhunTest 677 tests ⇒ master 677; parameters 896 and 16 in-file calculations; 674 priced (3 with no price). Health packages came with no test contents, so they are single priced lines.

## 5. Rollback
| What | How | Data impact |
|---|---|---|
| Website | Re-run Pages from the previous commit, or revert the merge | none |
| Backend | Render → Deploys → previous deploy → Rollback | none; new routes disappear, data stays |
| Rules | Firebase console → Rules → History → publish the earlier version | none |
| A master test edit | edit it back (a new version) or restore `labMaster/{code}/revisions/{n}` | new version only; nothing deleted |
| A formula | Retire the version (it can no longer be applied); re-apply an earlier validated version with *replace*, or restore the earlier master definition | laboratories keep what they synced until they sync again |
| A layout | choose *Scan2Plate standard* | none; issued reports keep the layout they were issued with |
| Expenses, doctors | nothing destructive exists; entries are cancelled or switched off, never deleted | none |
| Bad data | restore the export into a scratch project and copy back only what is needed | the only step that changes data |
Reports already issued stay verifiable as long as the backend with `/api/lab-verify` is deployed.

## 6. Known limits and not built
- **Culture:** no breakpoint numbers or panels ship; each laboratory enters its own, and its qualified staff stay responsible for every result. Referral **commission** is deliberately not calculated. Health packages have no contents.
- Three source formulas are text only: Martin-Hopkins LDL (needs a factor table), HOMA-IR (needs fasting status) and INR (needs the laboratory's own constants). A patient with no recorded sex is "not calculable" for sex-dependent formulas (the source assumed male).
- Master screens read up to 3000 tests per request; lists are capped (100 laboratories in Lab usage, 300 expenses shown, one year per report period).
- The lab page keeps a live listener over the laboratory's own tests (about 700 small documents); revisit beyond a few thousand tests.
- Carried over from earlier: GST invoice settings with your accountant, tracked `node_modules` in git, moderate backend advisories, the Android debug-APK workflow, hotel/offline-POS test flakiness (a `lab-api` search test also failed once under load and passed on reruns).

## 7. Running the tests
```bash
for f in test/*.test.mjs; do node --test --test-force-exit $f; done   # one file at a time (each starts its own server)
npm run test:rules                                                    # Firestore rules emulator
npm run predeploy                                                     # cache tokens, links and page checks
```
`test/lab-workflow.test.mjs` is the end-to-end flow: Super Admin imports the master and registers and validates a formula, a laboratory adopts and prices it, sets its layout, adds a doctor, registers a patient and an order, collects samples, enters results (the registry formula calculates from sex and age), verifies and approves, issues a report (prefix and layout kept), records an expense and reads the day book; a rival laboratory and an unauthenticated caller reach none of it, and Super Admin sees counts only.
