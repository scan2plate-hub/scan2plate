// Fixtures are synthetic ("Analyte A", unit "u"): they are not clinical values.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(10300, 100);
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

const B = "RST_LABC_AAAA", B2 = "RST_LABC_BBBB", API = `/api/lab/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", TECH = "t-tech", WAITER = "t-waiter", RIVAL = "t-rival";

function reset() {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [TECH, "u-tech"], [WAITER, "u-waiter"], [RIVAL, "u-rival"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  for (const [id, owner] of [[B, "u-owner"], [B2, "u-rival"]]) admin.seed(`restaurants/${id}`, { restaurantName: "Lab", businessType: "laboratory", productId: "laboratory", adminUid: owner, subscriptionStatus: "active", subscriptionEnd: new Date(Date.now() + 30 * 864e5).toISOString() });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-tech_" + B, { uid: "u-tech", businessId: B, role: "staff", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER, api = API) => call("POST", api + path, body, token);
const getReq = (path, token = OWNER, api = API) => call("GET", api + path, undefined, token);
const listDoc = (id, biz = B) => admin.store.get(`restaurants/${biz}/lab_tests/${id}`);
const defDoc = (id, biz = B) => admin.store.get(`labData/${biz}/lab_testdefs/${id}`);
const PARAMS = [
  { name: "Analyte A", unit: "u", decimals: 1, ranges: [{ sex: "male", ageMinDays: 6570, low: 10, high: 20, criticalLow: 5, criticalHigh: 40 }, { sex: "female", ageMinDays: 6570, low: 8, high: 18 }, { sex: "any", ageMinDays: 0, ageMaxDays: 6570, low: 1, high: 2 }] },
  { name: "Colour", kind: "choice", choices: "Pale,Dark", ranges: [{ expected: "Pale" }] }
];

test("a test with parameters: the list copy is lean, the definition is stored API-only, both versioned", async () => {
  reset();
  const made = await post("/tests", { name: "Panel A", code: "pa", price: 250, category: "Group 1", preparation: "Fast 8 hours", method: "Manual", parameters: PARAMS });
  assert.equal(made.status, 201);
  const list = listDoc(made.body.id), def = defDoc(made.body.id);
  assert.equal(list.paramCount, 2); assert.equal(list.category, "Group 1"); assert.equal(list.parameters, undefined);
  assert.equal(def.parameters.length, 2); assert.equal(def.version, 1);
  const got = await getReq(`/tests/${made.body.id}`, TECH);
  assert.equal(got.status, 200);
  assert.equal(got.body.test.parameters[0].ranges.length, 3);
  assert.equal(got.body.test.parameters[0].ranges[0].criticalHigh, 40);
  assert.equal(got.body.test.preparation, "Fast 8 hours");
  const edited = await post("/tests", { id: made.body.id, name: "Panel A", code: "pa", price: 300, parameters: PARAMS.slice(0, 1) });
  assert.equal(edited.body.version, 2);
  assert.equal(defDoc(made.body.id).parameters.length, 1);
  assert.equal(listDoc(made.body.id).paramCount, 1);
});

test("saving without a parameters list (the older form) keeps the stored parameters", async () => {
  reset();
  const id = (await post("/tests", { name: "Panel A", price: 100, parameters: PARAMS })).body.id;
  assert.equal((await post("/tests", { id, name: "Panel A", price: 120 })).status, 200);
  assert.equal(defDoc(id).parameters.length, 2, "parameters survive a price edit");
  assert.equal(listDoc(id).price, 120);
  assert.equal(listDoc(id).paramCount, 2);
  assert.equal((await post("/tests", { id, name: "Panel A", price: 120, parameters: [] })).status, 200);
  assert.equal(defDoc(id).parameters.length, 0, "an explicit empty list does clear them");
});

test("bad definitions are refused with the first problem and nothing is written", async () => {
  reset();
  const bad = [
    { name: "T", price: 1, parameters: [{ name: "A", ranges: [{ low: 5, high: 1 }] }] },
    { name: "T", price: 1, parameters: [{ name: "A" }, { name: "A" }] },
    { name: "T", price: 1, parameters: [{ name: "A", ranges: [{ low: 1 }, { high: 9 }] }] },
    { name: "T", price: 1, parameters: [{ name: "A", kind: "choice", choices: "x" }] }
  ];
  for (const b of bad) assert.equal((await post("/tests", b)).status, 400, JSON.stringify(b).slice(0, 60));
  assert.equal(admin.readAll(`restaurants/${B}/lab_tests`).length, 0);
});

test("permissions: only manager+ edits the catalogue; lab staff may read a definition; waiter and outsiders may not", async () => {
  reset();
  const id = (await post("/tests", { name: "Panel A", price: 1, parameters: PARAMS })).body.id;
  for (const t of [TECH, CASHIER, WAITER]) assert.equal((await post("/tests", { name: "X", price: 1 }, t)).status, 403, `${t} edit`);
  assert.equal((await post("/tests/import", { rows: [{ name: "x", price: 1 }] }, TECH)).status, 403);
  assert.equal((await post("/profiles", { name: "Pack", price: 1, testIds: [id] }, CASHIER)).status, 403);
  assert.equal((await getReq(`/tests/${id}`, TECH)).status, 200);
  assert.equal((await getReq(`/tests/${id}`, CASHIER)).status, 200);
  assert.equal((await getReq(`/tests/${id}`, WAITER)).status, 403);
  assert.equal((await getReq(`/tests/${id}`, "nobody")).status, 401);
  assert.equal((await getReq(`/tests/${id}`, RIVAL)).status, 404, "another laboratory's owner cannot read it");
  assert.equal((await post("/tests", { id, name: "Hijack", price: 1 }, RIVAL)).status, 404);
  assert.equal((await getReq("/tests/does-not-exist")).status, 404);
});

test("tenant isolation: the same test id in another laboratory is a different record", async () => {
  reset();
  const a = (await post("/tests", { name: "Mine", price: 1, parameters: PARAMS })).body.id;
  const b = (await post("/tests", { name: "Theirs", price: 2, parameters: [] }, RIVAL, `/api/lab/${B2}`)).body.id;
  assert.equal(listDoc(a, B).name, "Mine");
  assert.equal(listDoc(b, B2).name, "Theirs");
  assert.equal((await getReq(`/tests/${b}`)).status, 404, "owner of A cannot read B's test through A's route");
  assert.equal((await getReq(`/tests/${b}`, RIVAL, `/api/lab/${B2}`)).body.test.parameters.length, 0);
  assert.equal((await post("/tests/import", { rows: [{ name: "Injected", price: 1 }] }, OWNER, `/api/lab/${B2}`)).status, 404);
});

test("import: dry run changes nothing; a real run needs clean rows or skipInvalid; same code updates", async () => {
  reset();
  const rows = [{ name: "Alpha", code: "A1", price: 100, category: "G1" }, { name: "Beta", code: "B1", price: 200 }, { name: "", code: "C1", price: 5 }];
  const dry = await post("/tests/import", { rows, dryRun: true });
  assert.deepEqual([dry.body.total, dry.body.valid, dry.body.invalid, dry.body.wouldCreate, dry.body.wouldUpdate], [3, 2, 1, 2, 0]);
  assert.equal(dry.body.problems[0].row, 3);
  assert.equal(admin.readAll(`restaurants/${B}/lab_tests`).length, 0, "dry run wrote nothing");
  const refused = await post("/tests/import", { rows });
  assert.equal(refused.status, 400); assert.match(refused.body.error, /1 row/);
  assert.equal(admin.readAll(`restaurants/${B}/lab_tests`).length, 0);
  const ok = await post("/tests/import", { rows, skipInvalid: true });
  assert.deepEqual([ok.body.created, ok.body.updated, ok.body.skipped], [2, 0, 1]);
  const firstId = admin.readAll(`restaurants/${B}/lab_tests`).find(t => t.data.code === "A1").id;
  await post("/tests", { id: firstId, name: "Alpha", code: "A1", price: 100, parameters: PARAMS });
  const again = await post("/tests/import", { rows: [{ name: "Alpha renamed", code: "A1", price: 150 }], dryRun: false });
  assert.deepEqual([again.body.created, again.body.updated], [0, 1]);
  assert.equal(admin.readAll(`restaurants/${B}/lab_tests`).length, 2, "no duplicate was created");
  assert.equal(listDoc(firstId).price, 150);
  assert.equal(defDoc(firstId).parameters.length, 2, "an import row with no parameters keeps the stored ones");
  assert.equal((await post("/tests/import", { rows: [] })).status, 400);
  assert.equal((await post("/tests/import", {})).status, 400);
});

test("import: 700 tests in one go, then again with no duplicates", async () => {
  reset();
  const rows = Array.from({ length: 700 }, (_, i) => ({ name: `Demo test ${i + 1}`, code: `D${i + 1}`, price: 50 + (i % 40), category: `Group ${(i % 9) + 1}`, sampleType: i % 3 ? "blood" : "urine" }));
  const t0 = Date.now();
  const first = await post("/tests/import", { rows });
  assert.equal(first.status, 200); assert.equal(first.body.created, 700);
  assert.equal(admin.readAll(`restaurants/${B}/lab_tests`).length, 700);
  assert.equal(admin.readAll(`labData/${B}/lab_testdefs`).length, 700);
  const second = await post("/tests/import", { rows });
  assert.deepEqual([second.body.created, second.body.updated], [0, 700]);
  assert.equal(admin.readAll(`restaurants/${B}/lab_tests`).length, 700);
  assert.ok(Date.now() - t0 < 20_000, "700 rows twice finishes in a reasonable time on the stub");
  assert.equal((await post("/tests/import", { rows: Array.from({ length: 1001 }, (_, i) => ({ name: `T${i}`, price: 1 })) })).status, 400, "over the row limit");
});

test("import with parameters in JSON rows stores them with their ranges", async () => {
  reset();
  const r = await post("/tests/import", { rows: [{ name: "With params", code: "WP", price: 10, parameters: PARAMS }] });
  assert.equal(r.body.created, 1);
  const id = admin.readAll(`restaurants/${B}/lab_tests`)[0].id;
  assert.equal(defDoc(id).parameters[0].ranges[1].sex, "female");
  const bad = await post("/tests/import", { rows: [{ name: "Bad", code: "BD", price: 10, parameters: [{ name: "A", ranges: [{ low: 9, high: 1 }] }] }], dryRun: true });
  assert.equal(bad.body.invalid, 1);
});

test("profiles: need real tests of this laboratory; edit; audited by id only", async () => {
  reset();
  const a = (await post("/tests", { name: "Test A", price: 10 })).body.id, b = (await post("/tests", { name: "Test B", price: 20 })).body.id;
  const foreign = (await post("/tests", { name: "Test F", price: 20 }, RIVAL, `/api/lab/${B2}`)).body.id;
  assert.equal((await post("/profiles", { name: "Pack", price: 25, testIds: [a, foreign] })).status, 400, "a test from another lab is refused");
  assert.equal((await post("/profiles", { name: "Pack", price: 25, testIds: [] })).status, 400);
  const made = await post("/profiles", { name: "Pack", code: "pk", price: 25, testIds: [a, b], description: "Two tests" });
  assert.equal(made.status, 201);
  const doc = admin.store.get(`restaurants/${B}/lab_profiles/${made.body.id}`);
  assert.deepEqual([doc.name, doc.price, doc.testIds.length, doc.code], ["Pack", 25, 2, "PK"]);
  assert.equal((await post("/profiles", { id: made.body.id, name: "Pack v2", price: 30, testIds: [a] })).status, 200);
  assert.equal(admin.store.get(`restaurants/${B}/lab_profiles/${made.body.id}`).name, "Pack v2");
  assert.equal((await post("/profiles", { id: "nope", name: "Pack", price: 1, testIds: [a] })).status, 404);
  const logs = admin.readAll("auditLogs").map(l => l.data).filter(l => /profile|test_|catalogue/.test(l.action));
  assert.ok(logs.length >= 5);
  assert.ok(!JSON.stringify(logs).includes("Two tests"), "descriptions are not copied into the audit trail");
});

test("no clinical content is invented: a test saved with no ranges has none, and nothing fills them in", async () => {
  reset();
  const id = (await post("/tests", { name: "Hemoglobin", price: 100, parameters: [{ name: "Hemoglobin", unit: "g/dL" }] })).body.id;
  const def = (await getReq(`/tests/${id}`)).body.test.parameters[0];
  assert.deepEqual(def.ranges, []);
  assert.equal(def.unit, "g/dL", "the unit is only what the lab typed");
});
