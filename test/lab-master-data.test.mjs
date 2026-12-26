// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.LAB_MASTER_CACHE_MS = "0";
process.env.PORT = testPort(12300, 100);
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
function begin() {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [SUPER, "u-super"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
}
// Synthetic fixtures only.
const P = (code, name, extra = {}) => ({ name, code, kind: "number", unit: "u", decimals: 1, ...extra });
const T = (code, name, category, parameters, price = 100) => ({ name, code, price, category, sampleType: "blood", parameters });
const seedMaster = () => sa("POST", "/lab-master/import", { rows: [
  T("A1", "Alpha test", "Chem", [P("X", "Part X"), P("Y", "Part Y", { unit: "mg" })]),
  T("A2", "Beta test", "Chem", [P("X", "Part X", { unit: "g" })]),
  T("B1", "Gamma test", "Haem", [P("Z", "Part Z")])
], source: "test" });

test("edit one master test: new version, old one kept, laboratories untouched, bad edits refused", async () => {
  begin(); await seedMaster();
  const lab = "RST_LABM_AAAA"; admin.seed(`restaurants/${lab}/lab_tests/A1`, { code: "A1", name: "Alpha test", masterCode: "A1", masterVersion: 1, price: 150 });
  assert.equal((await sa("POST", "/lab-master/tests/A1/definition", { changes: { name: "Alpha renamed" } })).status, 400, "a change note is required");
  assert.equal((await sa("POST", "/lab-master/tests/A1/definition", { changes: {}, changeNote: "nothing" })).status, 400, "no change");
  assert.equal((await sa("POST", "/lab-master/tests/NOPE/definition", { changes: { name: "x" }, changeNote: "nope" })).status, 404);
  assert.equal((await sa("POST", "/lab-master/tests/A1/definition", { changes: { parameters: [P("X", "Part X", { formula: "X + 1" })] }, changeNote: "bad formula" })).status, 400, "a formula that uses itself is refused");
  assert.equal((await sa("POST", "/lab-master/tests/A1/definition", { changes: { name: "" }, changeNote: "empty name" })).status, 400);
  const ok = await sa("POST", "/lab-master/tests/A1/definition", { changes: { name: "Alpha renamed", parameters: [P("X", "Part X"), P("Y", "Part Y", { unit: "g" })] }, changeNote: "fix unit" });
  assert.equal(ok.status, 200); assert.equal(ok.body.version, 2);
  const now = store("labMaster/A1"); assert.equal(now.name, "Alpha renamed"); assert.equal(now.version, 2); assert.equal(now.masterPrice, 100, "the price is not touched"); assert.equal(now.paramCount, 2);
  assert.equal(store("labMaster/A1/revisions/1").name, "Alpha test", "version 1 is kept");
  assert.equal(store(`restaurants/${lab}/lab_tests/A1`).price, 150, "a laboratory's own record is untouched");
  assert.equal((await sa("POST", "/lab-master/tests/A1/definition", { changes: { name: "Alpha renamed" }, changeNote: "again" })).status, 400, "same again is nothing");
});

test("rename or merge a category: preview changes nothing, apply versions each test", async () => {
  begin(); await seedMaster();
  assert.equal((await sa("POST", "/lab-master/categories/rename", { from: "Chem", to: "Chem", dryRun: true })).status, 400);
  assert.equal((await sa("POST", "/lab-master/categories/rename", { from: "", to: "X" })).status, 400);
  const dry = (await sa("POST", "/lab-master/categories/rename", { from: "Chem", to: "Haem", dryRun: true })).body;
  assert.deepEqual([dry.tests, dry.merging], [2, true]); assert.equal(store("labMaster/A1").category, "Chem");
  assert.equal((await sa("POST", "/lab-master/categories/rename", { from: "Nope", to: "Other" })).status, 404);
  const done = await sa("POST", "/lab-master/categories/rename", { from: "Chem", to: "Haem" });
  assert.equal(done.body.tests, 2);
  for (const c of ["A1", "A2"]) { assert.equal(store(`labMaster/${c}`).category, "Haem"); assert.equal(store(`labMaster/${c}`).version, 2); assert.equal(store(`labMaster/${c}/revisions/1`).category, "Chem"); }
  assert.equal(store("labMaster/B1").version, 1, "other tests are untouched");
});

test("parameter library: counts, units, mixed units flagged", async () => {
  begin(); await seedMaster();
  const all = (await sa("GET", "/lab-master/parameters")).body;
  const x = all.parameters.find(p => p.name === "Part X");
  assert.equal(x.tests, 2); assert.equal(x.mixedUnits, true); assert.deepEqual(x.units.map(u => u.unit).sort(), ["g", "u"]);
  assert.equal(all.totals.parameters, 3); assert.equal(all.totals.mixedUnits, 1);
  assert.deepEqual((await sa("GET", "/lab-master/parameters?mixedUnits=1")).body.parameters.map(p => p.name), ["Part X"]);
  assert.equal((await sa("GET", "/lab-master/parameters?q=zzz")).body.total, 0, "no match");
});

test("usage per master test and across laboratories: counts only, labs only, capped list", async () => {
  begin(); await seedMaster();
  const lab = (id, extra = {}) => admin.seed(`restaurants/${id}`, { restaurantName: `Lab ${id}`, businessType: "laboratory", status: "active", subscriptionStatus: "active", ...extra });
  lab("L1"); lab("L2", { demo: true }); admin.seed("restaurants/R1", { restaurantName: "A cafe", businessType: "restaurant" });
  admin.seed("restaurants/L1/lab_tests/A1", { code: "A1", masterCode: "A1" }); admin.seed("restaurants/L2/lab_tests/A1", { code: "A1", masterCode: "A1", masterDetached: true });
  admin.seed("restaurants/L1/lab_tests/B1", { code: "B1", masterCode: "B1" });
  const u = (await sa("GET", "/lab-master/tests/A1/usage")).body;
  assert.deepEqual([u.labsChecked, u.adopted, u.detached], [2, 2, 1], "the restaurant is not counted");
  admin.seed("labData/L1/lab_orders/o1", { date: new Date().toISOString().slice(0, 10), patientName: "SECRET PATIENT" }); admin.seed("labData/L1/lab_reports/r1", { reportNo: "X" });
  const r = await sa("GET", "/lab-usage");
  assert.equal(r.status, 200); assert.equal(r.body.summary.labs, 2); assert.equal(r.body.summary.demo, 1);
  const l1 = r.body.labs.find(l => l.id === "L1");
  assert.deepEqual([l1.ordersLast30Days, l1.reportsIssued, l1.tests], [1, 1, 2]);
  assert.equal(JSON.stringify(r.body).includes("SECRET PATIENT"), false, "no patient data in the usage view");
  assert.equal(r.body.labs.some(l => l.id === "R1"), false);
  assert.equal((await sa("GET", "/lab-usage?q=l2")).body.labs.length, 1);
});

test("all of it is Super Admin only", async () => {
  begin(); await seedMaster();
  for (const [method, path, body] of [["POST", "/lab-master/tests/A1/definition", { changes: { name: "Hack" }, changeNote: "no" }], ["POST", "/lab-master/categories/rename", { from: "Chem", to: "Hack" }], ["GET", "/lab-master/parameters"], ["GET", "/lab-master/tests/A1/usage"], ["GET", "/lab-usage"]]) {
    const r = await sa(method, path, body, OWNER); assert.ok([401, 403].includes(r.status), `${path} -> ${r.status}`);
  }
  assert.equal(store("labMaster/A1").name, "Alpha test"); assert.equal(store("labMaster/A1").category, "Chem");
});
