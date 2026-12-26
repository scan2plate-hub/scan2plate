// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.LAB_MASTER_CACHE_MS = "0";
process.env.PORT = testPort(11900, 100);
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

const B = "RST_LABM_AAAA", B2 = "RST_LABM_BBBB", API = `/api/lab/${B}`, API2 = `/api/lab/${B2}`;
const OWNER = "t-owner", CASHIER = "t-cashier", TECH = "t-tech", RIVAL = "t-rival", SUPER = "t-super", SA = "/api/superadmin";
const ist = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const send = (method, path, body, token) => call(method, path, body, token);
const post = (path, body, token = OWNER, api = API) => send("POST", api + path, body, token);
const get = (path, token = OWNER, api = API) => send("GET", api + path, undefined, token);
const sa = (method, path, body) => send(method, SA + path, body, SUPER);
const store = path => admin.store.get(path);
const keys = prefix => [...admin.store.keys()].filter(k => k.startsWith(prefix));

function begin() {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [TECH, "u-tech"], [RIVAL, "u-rival"], [SUPER, "u-super"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
  for (const [id, owner] of [[B, "u-owner"], [B2, "u-rival"]]) admin.seed(`restaurants/${id}`, { restaurantName: "Lab", businessType: "laboratory", productId: "laboratory", adminUid: owner, subscriptionStatus: "active", billingState: "active", planExpiryDate: new Date(Date.now() + 40 * 864e5).toISOString().slice(0, 10) });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-tech_" + B, { uid: "u-tech", businessId: B, role: "staff", status: "active" });
}
// Synthetic fixtures only: names, units and numbers here are made up and are not clinical values.
const row = (code, name, price, extra = {}) => ({ name, code, price, category: "Group A", sampleType: "blood", sourceId: `SRC-${code}`, parameters: [{ name: "Part One", code: "P1", kind: "number", unit: "u", decimals: 1, ranges: [{ sex: "any", low: 1, high: 2 }] }, { name: "Part Two", code: "P2", kind: "number", unit: "u", decimals: 1 }], ...extra });
const ROWS = () => [row("M1", "Master one", 100), row("M2", "Master two", 250, { category: "Group B" }), row("M3", "Master three", 400)];
const importMaster = (rows = ROWS(), extra = {}) => sa("POST", "/lab-master/import", { rows, source: "test", ...extra });

test("master import: dry run changes nothing; a real run creates; a repeat is all unchanged; a changed definition is a new version and keeps the old one", async () => {
  begin();
  const dry = await importMaster(ROWS(), { dryRun: true });
  assert.equal(dry.body.created, 3); assert.equal(keys("labMaster/").length, 0);
  const first = await importMaster();
  assert.deepEqual([first.body.created, first.body.updated, first.body.unchanged], [3, 0, 0]);
  assert.equal(store("labMaster/M1").masterPrice, 100); assert.equal(store("labMaster/M1").sourceId, "SRC-M1"); assert.equal(store("labMaster/M1").version, 1);
  const again = await importMaster();
  assert.deepEqual([again.body.created, again.body.updated, again.body.unchanged], [0, 0, 3]);
  const changed = ROWS(); changed[0].parameters[0].unit = "v";
  const third = await importMaster(changed);
  assert.deepEqual([third.body.created, third.body.updated, third.body.unchanged], [0, 1, 2]);
  assert.equal(store("labMaster/M1").version, 2); assert.equal(store("labMaster/M1").parameters[0].unit, "v");
  assert.equal(store("labMaster/M1/revisions/1").parameters[0].unit, "u", "the earlier definition is kept");
  assert.equal(store("labMaster/M1").masterPrice, 100, "a price in the file does not move an existing master price unless asked");
  assert.ok(keys("labMasterImports/").length >= 3, "every real run leaves a reconciliation report");
});

test("master import reports duplicates and invalid rows and refuses a partly bad file unless told to skip", async () => {
  begin();
  const rows = [...ROWS(), row("M1", "Master one again", 5), { name: "", code: "BAD", price: 1 }];
  const refused = await importMaster(rows);
  assert.equal(refused.status, 400); assert.equal(keys("labMaster/").length, 0);
  const ok = await importMaster(rows, { skipInvalid: true });
  assert.equal(ok.status, 200); assert.equal(ok.body.created, 3); assert.equal(ok.body.duplicates, 1); assert.equal(ok.body.failed, 1);
  assert.ok(ok.body.problems.length === 2);
});

test("the master catalogue is Super Admin only", async () => {
  begin();
  for (const [method, path, body] of [["POST", "/lab-master/import", { rows: ROWS() }], ["GET", "/lab-master", undefined], ["GET", "/lab-master/export", undefined], ["POST", "/lab-master/prices", { all: true, mode: "percent", value: 1, reason: "x1x" }]]) {
    const r = await send(method, SA + path, body, OWNER);
    assert.ok([401, 403].includes(r.status), `${path} -> ${r.status}`);
  }
  assert.equal(keys("labMaster/").length, 0);
});

test("master summary, list, export (importable back) and bulk master price with history", async () => {
  begin(); await importMaster();
  const s = (await sa("GET", "/lab-master")).body;
  assert.equal(s.totals.tests, 3); assert.equal(s.totals.categories, 2); assert.equal(s.totals.parameters, 6); assert.equal(s.totals.priced, 3);
  assert.equal((await sa("GET", "/lab-master/tests?q=two")).body.tests.length, 1);
  const exp = (await sa("GET", "/lab-master/export")).body;
  assert.equal(exp.total, 3);
  const back = await importMaster(exp.rows, { dryRun: true });
  assert.deepEqual([back.body.created, back.body.updated, back.body.unchanged], [0, 0, 3], "an export imports back as no change");
  const dry = await sa("POST", "/lab-master/prices", { category: "Group A", mode: "percent", value: 10, round: "rupee", dryRun: true });
  assert.equal(dry.body.changed, 2); assert.equal(store("labMaster/M1").masterPrice, 100);
  assert.equal((await sa("POST", "/lab-master/prices", { category: "Group A", mode: "percent", value: 10 })).status, 400, "a reason is required");
  assert.equal((await sa("POST", "/lab-master/prices", { category: "Group A", mode: "percent", value: 10, round: "rupee", reason: "annual revision" })).body.changed, 2);
  assert.equal(store("labMaster/M1").masterPrice, 110); assert.equal(store("labMaster/M3").masterPrice, 440); assert.equal(store("labMaster/M2").masterPrice, 250);
  const one = (await sa("GET", "/lab-master/tests/M1")).body;
  assert.ok(one.priceHistory.some(h => h.to === 110 && h.from === 100));
});

test("a laboratory adopts the master catalogue at the master price, keeps its own price afterwards, and never loses its own tests", async () => {
  begin(); await importMaster();
  assert.equal((await post("/tests", { name: "Own test", code: "M2", price: 999, sampleType: "blood" })).status, 201);   // same code, own test
  const dry = await post("/master/adopt", { dryRun: true });
  assert.deepEqual([dry.body.willAdd, dry.body.conflicts], [2, 1]);
  const done = await post("/master/adopt", {});
  assert.equal(done.body.willAdd, 2);
  const mine = keys(`restaurants/${B}/lab_tests/`).map(k => store(k));
  const m1 = mine.find(t => t.masterCode === "M1");
  assert.equal(m1.price, 100); assert.equal(m1.masterPrice, 100); assert.equal(m1.paramCount, 2);
  assert.equal(mine.find(t => t.code === "M2").price, 999, "the laboratory's own test is untouched");
  assert.equal(mine.length, 3);
  const defs = keys(`labData/${B}/lab_testdefs/`);
  assert.equal(defs.length, 3);
  assert.equal((await post("/master/adopt", {})).body.willAdd, 0, "adopting again adds nothing");
  const st = (await get("/master/status")).body;
  assert.deepEqual([st.master, st.adopted, st.missing, st.conflicts], [3, 2, 0, 1]);
  // the laboratory sets its own price; a later master price change does not touch it
  const id = keys(`restaurants/${B}/lab_tests/`).find(k => store(k).masterCode === "M1").split("/").pop();
  const set = await post("/prices/apply", { rows: [{ code: "M1", price: 80 }], reason: "local rate" });
  assert.equal(set.body.changed, 1); assert.equal(store(`restaurants/${B}/lab_tests/${id}`).price, 80);
  await sa("POST", "/lab-master/prices", { all: true, mode: "percent", value: 50, reason: "master moves" });
  assert.equal(store(`restaurants/${B}/lab_tests/${id}`).price, 80, "master price changes never change a laboratory's price");
  // another laboratory is not affected by lab A's adoption or prices
  assert.equal(keys(`restaurants/${B2}/lab_tests/`).length, 0);
});

test("sync updates the definition but keeps the laboratory's price; a test the laboratory edited is detached and skipped", async () => {
  begin(); await importMaster(); await post("/master/adopt", {});
  const idOf = code => keys(`restaurants/${B}/lab_tests/`).find(k => store(k).masterCode === code).split("/").pop();
  await post("/prices/apply", { rows: [{ code: "M1", price: 70 }], reason: "local rate" });
  const changed = ROWS(); changed[0].parameters[0].unit = "v"; changed[1].parameters[0].unit = "v";
  await importMaster(changed);
  // the laboratory edits M2's parameters itself: it detaches
  const m2 = (await get(`/tests/${idOf("M2")}`)).body.test;
  assert.equal((await post("/tests", { ...m2, id: idOf("M2"), parameters: m2.parameters.map(p => ({ ...p, unit: "own" })) })).status, 200);
  assert.equal(store(`restaurants/${B}/lab_tests/${idOf("M2")}`).masterDetached, true);
  const dry = await post("/master/adopt", { mode: "sync", dryRun: true });
  assert.deepEqual([dry.body.willSync, dry.body.detached], [1, 1]);
  await post("/master/adopt", { mode: "sync" });
  assert.equal((await get(`/tests/${idOf("M1")}`)).body.test.parameters[0].unit, "v");
  assert.equal(store(`restaurants/${B}/lab_tests/${idOf("M1")}`).price, 70, "the laboratory price survives a sync");
  assert.equal((await get(`/tests/${idOf("M2")}`)).body.test.parameters[0].unit, "own", "a detached test keeps the laboratory's own edit");
});

test("price list: dry run, apply with a reason, history, bulk change, bad rows, and who may do it", async () => {
  begin(); await importMaster(); await post("/master/adopt", {});
  const rows = [{ code: "M1", price: 90, offerPrice: 70, offerFrom: ist(), offerTo: ist(), emergencyPrice: 150 }, { code: "ZZZ", price: 5 }, { code: "M3", price: "abc" }];
  const dry = await post("/prices/apply", { rows, dryRun: true });
  assert.deepEqual([dry.body.changed, dry.body.unknown, dry.body.invalid], [1, 1, 1]); assert.equal(keys(`labData/${B}/lab_pricehistory/`).length, 0);
  assert.equal((await post("/prices/apply", { rows: [rows[0]] })).status, 400, "a reason is required");
  assert.equal((await post("/prices/apply", { rows, reason: "new rates" })).status, 400, "an invalid row stops the run");
  const ok = await post("/prices/apply", { rows, reason: "new rates", skipInvalid: true });
  assert.equal(ok.body.changed, 1);
  const history = (await get("/prices/history?code=M1")).body.history;
  assert.equal(history.length, 1); assert.equal(history[0].changes.price.from, 100); assert.equal(history[0].changes.price.to, 90); assert.equal(history[0].reason, "new rates");
  const bulk = await post("/prices/bulk", { category: "Group A", mode: "percent", value: -10, round: "rupee", reason: "festival", dryRun: true });
  assert.equal(bulk.body.changed, 2);
  await post("/prices/bulk", { category: "Group A", mode: "percent", value: -10, round: "rupee", reason: "festival" });
  assert.equal((await get("/prices")).body.rows.find(r => r.code === "M1").price, 81);
  assert.equal((await post("/prices/reset-to-master", { reason: "back to master" })).body.changed, 2);
  assert.equal((await get("/prices")).body.rows.find(r => r.code === "M1").price, 100);
  // who may change prices
  for (const token of [CASHIER, TECH]) assert.equal((await post("/prices/apply", { rows: [rows[0]], reason: "no right" }, token)).status, 403);
  assert.equal((await post("/prices/apply", { rows: [rows[0]], reason: "other lab" }, RIVAL)).status, 404, "another laboratory's owner cannot touch these prices");
  assert.equal((await get("/prices", RIVAL)).status, 404);
});

test("billing uses the standing discount, the offer window and the emergency price; an order keeps the price it was placed at", async () => {
  begin(); await importMaster(); await post("/master/adopt", {});
  const patient = (await post("/patients", { name: "Test Patient", phone: "9876543210", gender: "male", age: 30, consent: true }, TECH)).body.id;
  const id = code => keys(`restaurants/${B}/lab_tests/`).find(k => store(k).masterCode === code).split("/").pop();
  await post("/prices/apply", { rows: [{ code: "M1", price: 200, discountPercent: 10 }, { code: "M2", price: 300, offerPrice: 220, offerFrom: ist(), offerTo: ist() }, { code: "M3", price: 500, emergencyPrice: 800 }], reason: "setup" });
  const billOf = async body => { const r = await post("/orders", { patientId: patient, ...body }, CASHIER); assert.equal(r.status, 201, JSON.stringify(r.body)); return store(keys(`labData/${B}/lab_bills/`).map(k => k).find(k => store(k).orderId === r.body.id)); };
  const b1 = await billOf({ testIds: [id("M1")] }); assert.equal(b1.totals.total, 180);
  const b2 = await billOf({ testIds: [id("M2")] }); assert.equal(b2.totals.total, 220);
  const b3 = await billOf({ testIds: [id("M3")] }); assert.equal(b3.totals.total, 500);
  const b4 = await billOf({ testIds: [id("M3")], emergency: true }); assert.equal(b4.totals.total, 800); assert.equal(b4.emergency, true);
  await post("/prices/apply", { rows: [{ code: "M1", price: 1000 }], reason: "later change" });
  assert.equal(b1.totals.total, 180, "the placed bill is unchanged");
  const order = keys(`labData/${B}/lab_orders/`).map(k => store(k)).find(o => o.tests?.some(t => t.code === "M1"));
  assert.equal(order.tests[0].price, 180, "the order snapshot holds the price charged");
});
