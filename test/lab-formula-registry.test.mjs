// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.LAB_MASTER_CACHE_MS = "0";
process.env.PORT = testPort(12100, 100);
process.env.RAZORPAY_KEY_ID = "rzp_test_stub";
process.env.RAZORPAY_KEY_SECRET = "secret_stub";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_stub";
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" });
process.env.FIREBASE_STORAGE_BUCKET = "stub.appspot.com";
register("./stubs/backend-loader.mjs", pathToFileURL(`${import.meta.dirname}/`));

const admin = await import("./stubs/firebase-admin-stub.mjs");
await import("../backend/server.js");
const BASE = `http://127.0.0.1:${process.env.PORT}`;
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }
const call = (method, path, body, token) => fetch(`${BASE}${path}`, {
  method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, body: await r.json() }));

const OWNER = "t-owner", SUPER = "t-super", SA = "/api/superadmin";
const sa = (method, path, body, token = SUPER) => call(method, SA + path, body, token);
const store = path => admin.store.get(path);
const keys = prefix => [...admin.store.keys()].filter(k => k.startsWith(prefix));
function begin() {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [SUPER, "u-super"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
}
// Synthetic fixtures only: made-up names and numbers, not clinical.
const RATIO = (extra = {}) => ({
  id: "TEST.RATIO", name: "Test ratio", panel: "Demo", outputCode: "RATIO", outputUnit: "ratio", precision: 2,
  inputs: [{ code: "PART_A", unit: "u" }, { code: "PART_B", unit: "u", aliases: ["BEE"] }],
  expression: 'IF(PART_B > 0, PART_A / PART_B, NA("Part B must be above zero."))', formulaText: "Part A divided by Part B",
  conditions: "Part B above zero", sourceRef: { title: "Made-up demo", type: "demo" },
  examples: [{ inputs: { PART_A: 6, PART_B: 3 }, expected: 2 }, { inputs: { PART_A: 1, PART_B: 0 }, expected: null }], ...extra
});
const param = (code, name, extra = {}) => ({ name, code, kind: "number", unit: "u", decimals: 1, ...extra });
const masterTest = (code, parameters) => ({ name: `Test ${code}`, code, price: 100, category: "Demo", sampleType: "blood", parameters });
const importMaster = rows => sa("POST", "/lab-master/import", { rows, source: "test" });
const validate = (id, n, body = { validatedBy: "Dr Example" }) => sa("POST", `/lab-formulas/${id}/versions/${n}/validate`, body);

test("registry: create, list, a version is immutable, a revision is a new version with the old one kept", async () => {
  begin();
  const made = await sa("POST", "/lab-formulas", RATIO());
  assert.equal(made.status, 201); assert.equal(store("formulas-none"), undefined);
  assert.equal(store("labFormulas/TEST.RATIO/versions/1").status, "draft");
  assert.equal((await sa("POST", "/lab-formulas", RATIO())).status, 409, "an id cannot be created twice");
  assert.equal((await sa("POST", "/lab-formulas/TEST.RATIO/revise", { changes: { precision: 3 } })).status, 400, "a change note is required");
  assert.equal((await sa("POST", "/lab-formulas/TEST.RATIO/revise", { changes: {}, changeNote: "nothing" })).status, 400, "an empty change is refused");
  const rev = await sa("POST", "/lab-formulas/TEST.RATIO/revise", { changes: { precision: 3 }, changeNote: "more decimals" });
  assert.equal(rev.body.version, 2);
  assert.equal(store("labFormulas/TEST.RATIO/versions/1").precision, 2, "version 1 is untouched");
  assert.equal(store("labFormulas/TEST.RATIO/versions/2").precision, 3);
  const list = (await sa("GET", "/lab-formulas")).body;
  assert.equal(list.totals.formulas, 1); assert.equal(list.formulas[0].latest, 2);
  const one = (await sa("GET", "/lab-formulas/TEST.RATIO")).body;
  assert.equal(one.versions.length, 2); assert.equal(one.versions[0].examplesCheck.passed, 2);
});

test("registry: bad definitions are refused", async () => {
  begin();
  for (const bad of [RATIO({ id: "x" }), RATIO({ expression: "PART_A / UNKNOWN" }), RATIO({ expression: "PART_A +" }), RATIO({ formulaText: "" }), RATIO({ precision: 9 }), RATIO({ sourceRef: { url: "http://x.test" } }), RATIO({ inputs: [{ code: "AGE" }] }), RATIO({ outputCode: "PART_A" }), RATIO({ examples: [{ inputs: { NOPE: 1 }, expected: 1 }] })]) {
    const r = await sa("POST", "/lab-formulas", bad);
    assert.equal(r.status, 400, JSON.stringify(r.body));
  }
  assert.equal(keys("labFormulas/").length, 0);
});

test("validation needs a name, an executable expression and worked examples that all pass", async () => {
  begin(); await sa("POST", "/lab-formulas", RATIO());
  assert.equal((await validate("TEST.RATIO", 1, {})).status, 400, "a named person is required");
  await sa("POST", "/lab-formulas", RATIO({ id: "TEST.NOEX", examples: [] }));
  assert.equal((await validate("TEST.NOEX", 1)).status, 400, "no examples");
  await sa("POST", "/lab-formulas", RATIO({ id: "TEST.WRONG", examples: [{ inputs: { PART_A: 6, PART_B: 3 }, expected: 3 }] }));
  assert.match((await validate("TEST.WRONG", 1)).body.error, /does not give the expected result/);
  await sa("POST", "/lab-formulas", RATIO({ id: "TEST.TEXT", expression: "" }));
  assert.equal((await validate("TEST.TEXT", 1)).status, 400, "a formula with no expression cannot be validated");
  assert.equal((await validate("TEST.RATIO", 1)).status, 200);
  assert.equal(store("labFormulas/TEST.RATIO/versions/1").status, "validated"); assert.equal(store("labFormulas/TEST.RATIO/versions/1").validatedBy, "Dr Example");
  assert.equal(store("labFormulas/TEST.RATIO").latestValidated, 1);
  assert.equal((await validate("TEST.RATIO", 1)).status, 400, "already validated");
  // a revision starts as a draft; the validated version stays available
  await sa("POST", "/lab-formulas/TEST.RATIO/revise", { changes: { precision: 4 }, changeNote: "more decimals" });
  assert.equal(store("labFormulas/TEST.RATIO").latestValidated, 1); assert.equal(store("labFormulas/TEST.RATIO").latestStatus, "draft");
  assert.equal((await sa("POST", "/lab-formulas/TEST.RATIO/versions/1/retire", { reason: "x" })).status, 400, "a reason is required");
  assert.equal((await sa("POST", "/lab-formulas/TEST.RATIO/versions/1/retire", { reason: "superseded" })).status, 200);
  assert.equal(store("labFormulas/TEST.RATIO").latestValidated, null);
});

test("import: enters as source_verified, repeat is unchanged, a change is a new version, a validated formula is never touched", async () => {
  begin();
  const dry = await sa("POST", "/lab-formulas/import", { rows: [RATIO(), { id: "bad" }], dryRun: true });
  assert.deepEqual([dry.body.created, dry.body.failed], [1, 1]); assert.equal(keys("labFormulas/").length, 0);
  assert.equal((await sa("POST", "/lab-formulas/import", { rows: [RATIO(), { id: "bad" }] })).status, 400);
  const ok = await sa("POST", "/lab-formulas/import", { rows: [RATIO(), { id: "bad" }], skipInvalid: true, source: "unit test" });
  assert.equal(ok.body.created, 1); assert.equal(store("labFormulas/TEST.RATIO/versions/1").status, "source_verified");
  assert.equal((await sa("POST", "/lab-formulas/import", { rows: [RATIO()] })).body.unchanged, 1);
  const changed = await sa("POST", "/lab-formulas/import", { rows: [RATIO({ precision: 3 })] });
  assert.equal(changed.body.newVersion, 1); assert.equal(store("labFormulas/TEST.RATIO/versions/2").status, "source_verified");
  await validate("TEST.RATIO", 2);
  const guarded = await sa("POST", "/lab-formulas/import", { rows: [RATIO({ precision: 5 })] });
  assert.equal(guarded.body.conflicts, 1); assert.equal(keys("labFormulas/TEST.RATIO/versions/").length, 2, "nothing new was written");
});

test("console: evaluates safely with sample inputs and patient context; never saves", async () => {
  begin();
  assert.deepEqual((await sa("POST", "/lab-formulas/evaluate", { expression: "A / B", inputs: { A: 6, B: 3 } })).body.value, 2);
  assert.equal((await sa("POST", "/lab-formulas/evaluate", { expression: "A / B", inputs: { A: 6, B: 0 } })).body.ok, false);
  assert.equal((await sa("POST", "/lab-formulas/evaluate", { expression: "A +", inputs: {} })).body.ok, false);
  assert.equal((await sa("POST", "/lab-formulas/evaluate", { expression: "IF(IS_FEMALE, 2, 1) * AGE", inputs: {}, context: { sex: "female", ageYears: 10 } })).body.value > 19.9, true);
  assert.equal((await sa("POST", "/lab-formulas/evaluate", { expression: "AGE", inputs: {}, context: {} })).body.ok, false, "no age, no answer");
  assert.equal(keys("labFormulas/").length, 0);
});

test("apply: only a validated version; maps inputs by code or alias; skips what does not fit; versions the master test and keeps the old one", async () => {
  begin();
  await importMaster([
    masterTest("T1", [param("PART_A", "Part A"), param("PART_B", "Part B"), param("RATIO", "Ratio")]),
    masterTest("T2", [param("PART_A", "Part A"), param("RATIO", "Ratio")]),                                   // no input B
    masterTest("T3", [param("PART_A", "Part A"), param("BEE", "Bee"), param("RATIO", "Ratio")]),               // B found by alias
    masterTest("T4", [param("PART_A", "Part A"), param("PART_B", "Part B"), param("RATIO", "Ratio", { formula: "PART_A + PART_B" })]),   // has its own formula
    masterTest("T5", [param("PART_A", "Part A"), param("PART_B", "Part B")])                                   // no output at all
  ]);
  await sa("POST", "/lab-formulas", RATIO());
  assert.equal((await sa("POST", "/lab-formulas/TEST.RATIO/versions/1/apply", { dryRun: true })).status, 400, "an unvalidated formula cannot be applied");
  await validate("TEST.RATIO", 1);
  const dry = (await sa("POST", "/lab-formulas/TEST.RATIO/versions/1/apply", { dryRun: true })).body;
  assert.deepEqual([dry.willApply, dry.skipped], [2, 2]);
  assert.equal(store("labMaster/T1").version, 1, "a dry run changes nothing");
  const real = (await sa("POST", "/lab-formulas/TEST.RATIO/versions/1/apply", {})).body;
  assert.equal(real.willApply, 2);
  const t1 = store("labMaster/T1"), p1 = t1.parameters.find(p => p.code === "RATIO");
  assert.equal(p1.formula, 'IF(PART_B > 0, PART_A / PART_B, NA("Part B must be above zero."))'); assert.equal(p1.formulaId, "TEST.RATIO"); assert.equal(p1.formulaVersion, 1); assert.equal(p1.decimals, 2);
  assert.equal(t1.version, 2); assert.equal(store("labMaster/T1/revisions/1").parameters.find(p => p.code === "RATIO").formula, "", "the earlier definition is kept");
  assert.match(store("labMaster/T3").parameters.find(p => p.code === "RATIO").formula, /BEE > 0, PART_A \/ BEE/, "an alias maps the input to this test's own parameter");
  assert.equal(store("labMaster/T2").version, 1); assert.equal(store("labMaster/T4").parameters.find(p => p.code === "RATIO").formula, "PART_A + PART_B", "an existing different formula is not overwritten");
  assert.equal((await sa("POST", "/lab-formulas/TEST.RATIO/versions/1/apply", {})).body.unchanged, 2, "applying again changes nothing");
  assert.equal((await sa("POST", "/lab-formulas/TEST.RATIO/versions/1/apply", { replace: true, testCodes: ["T4"] })).body.willApply, 1);
  assert.equal(store("labMaster/T4").parameters.find(p => p.code === "RATIO").formulaId, "TEST.RATIO");
  await sa("POST", "/lab-formulas/TEST.RATIO/versions/1/retire", { reason: "withdrawn" });
  assert.equal((await sa("POST", "/lab-formulas/TEST.RATIO/versions/1/apply", {})).status, 400, "a retired version cannot be applied");
});

test("the registry is Super Admin only", async () => {
  begin(); await sa("POST", "/lab-formulas", RATIO());
  for (const [method, path, body] of [["GET", "/lab-formulas"], ["GET", "/lab-formulas/TEST.RATIO"], ["POST", "/lab-formulas", RATIO({ id: "TEST.TWO" })], ["POST", "/lab-formulas/evaluate", { expression: "1" }], ["POST", "/lab-formulas/TEST.RATIO/versions/1/validate", { validatedBy: "Someone" }], ["POST", "/lab-formulas/import", { rows: [RATIO()] }]]) {
    const r = await sa(method, path, body, OWNER);
    assert.ok([401, 403].includes(r.status), `${path} -> ${r.status}`);
  }
  assert.equal(store("labFormulas/TEST.RATIO/versions/1").status, "draft");
});
