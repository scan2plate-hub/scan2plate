// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.LAB_MASTER_CACHE_MS = "60000";
process.env.PORT = testPort(12700, 100);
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

const SUPER = "t-super", SA = "/api/superadmin";
const sa = (method, path, body) => call(method, SA + path, body, SUPER);
const store = path => admin.store.get(path);
admin.resetStore(); admin.authUsers.set(SUPER, { uid: "u-super", email: "u-super@example.com" }); admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
const P = (code, name, extra = {}) => ({ name, code, kind: "number", unit: "u", decimals: 1, ...extra });
const rows = n => Array.from({ length: n }, (_, i) => ({ name: `Test ${i}`, code: `T${i}`, price: 10 + i, category: `Cat ${i % 12}`, sampleType: "blood", parameters: [P("A", "Part A"), P("B", "Part B"), P("R", "Ratio", { formula: "A / B" })] }));

test("the shared read-only copy of the master: lists are served from it, but any write shows up at once", async () => {
  assert.equal((await sa("POST", "/lab-master/import", { rows: rows(5), source: "t" })).status, 200);
  assert.equal((await sa("GET", "/lab-master")).body.totals.tests, 5);            // fills the copy
  admin.seed("labMaster/ZZ", { name: "Added behind the API's back", category: "X", masterPrice: 1, version: 1, parameters: [], active: true });
  assert.equal((await sa("GET", "/lab-master")).body.totals.tests, 5, "served from the short-lived copy");
  assert.equal((await sa("POST", "/lab-master/tests/T1/active", { active: false })).status, 200);   // a write drops the copy
  assert.equal((await sa("GET", "/lab-master")).body.totals.tests, 6, "after a write the list is fresh again");
  // planning a write never uses the copy: an import sees the real state
  admin.seed("labMaster/YY", { name: "Another", category: "X", masterPrice: 1, version: 1, parameters: [], active: true, hash: "h" });
  const dry = (await sa("POST", "/lab-master/import", { rows: rows(5), dryRun: true })).body;
  assert.equal(dry.unchanged + dry.created + dry.updated, 5);
  assert.equal(JSON.stringify(dry).includes("YY"), false);
});

test("a formula apply or a master edit also drops the copy", async () => {
  admin.resetStore(); admin.authUsers.set(SUPER, { uid: "u-super", email: "u-super@example.com" }); admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
  await sa("POST", "/lab-master/import", { rows: rows(3), source: "t" });
  assert.equal((await sa("GET", "/lab-master/parameters")).body.totals.parameters, 3, "Part A, Part B, Ratio");   // fills the copy
  // the category rename goes through the same door
  await sa("GET", "/lab-master"); assert.equal((await sa("POST", "/lab-master/categories/rename", { from: "Cat 0", to: "Renamed" })).status, 200);
  assert.equal((await sa("GET", "/lab-master")).body.categories.some(c => c.name === "Renamed"), true, "the rename is visible straight away");
  const edit = await sa("POST", "/lab-master/tests/T0/definition", { changes: { parameters: [P("A", "Part A"), P("B", "Part B"), P("C", "Part C"), P("R", "Ratio", { formula: "A / B" })] }, changeNote: "add a parameter" });
  assert.equal(edit.status, 200);
  const again = (await sa("GET", "/lab-master/parameters")).body;
  assert.equal(again.totals.parameters, 4, "the edit is visible straight away");
});

// A rough guard (generous limits) so a change that makes the common paths dramatically slower is noticed. Numbers are printed for the record.
test("speed of the common paths with a catalogue the size of the real one (700 tests)", async () => {
  admin.resetStore(); admin.authUsers.set(SUPER, { uid: "u-super", email: "u-super@example.com" }); admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
  const t0 = Date.now(); const imp = await sa("POST", "/lab-master/import", { rows: rows(700), source: "perf" }); const importMs = Date.now() - t0;
  assert.equal(imp.body.created, 700);
  const time = async (label, fn) => { const s = Date.now(); const r = await fn(); const ms = Date.now() - s; console.log(`# ${label}: ${ms} ms`); return [r, ms]; };
  const [, listMs] = await time("master list page (700 tests)", () => sa("GET", "/lab-master/tests?q=test+1&page=0"));
  const [, sumMs] = await time("master summary (700 tests)", () => sa("GET", "/lab-master"));
  const [, parMs] = await time("parameter library (700 tests, 2100 parameters)", () => sa("GET", "/lab-master/parameters"));
  console.log(`# import of 700 tests with 2100 parameters: ${importMs} ms`);
  assert.ok(importMs < 15000 && listMs < 2000 && sumMs < 2000 && parMs < 2000, "the common paths stay fast");
});
