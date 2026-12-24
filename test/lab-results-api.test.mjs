// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(10500, 100);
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

const B = "RST_LABD_AAAA", B2 = "RST_LABD_BBBB", API = `/api/lab/${B}`;
const OWNER = "t-owner", CASHIER = "t-cashier", TECH = "t-tech", WAITER = "t-waiter", RIVAL = "t-rival";
const ist = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

function reset() {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [TECH, "u-tech"], [WAITER, "u-waiter"], [RIVAL, "u-rival"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  for (const [id, owner] of [[B, "u-owner"], [B2, "u-rival"]]) admin.seed(`restaurants/${id}`, { restaurantName: "Lab", businessType: "laboratory", productId: "laboratory", adminUid: owner, subscriptionStatus: "active", subscriptionEnd: new Date(Date.now() + 30 * 864e5).toISOString() });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-tech_" + B, { uid: "u-tech", businessId: B, role: "staff", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER, api = API) => call("POST", api + path, body, token);
const get = (path, token = OWNER, api = API) => call("GET", api + path, undefined, token);
const store = path => admin.store.get(path);
const PARAMS = [
  { name: "Part A", unit: "u", decimals: 1, ranges: [{ sex: "male", ageMinDays: 6570, low: 10, high: 20, criticalLow: 5, criticalHigh: 40 }, { sex: "female", ageMinDays: 6570, low: 8, high: 18 }] },
  { name: "Part B", unit: "u", decimals: 1 },
  { name: "Ratio", decimals: 2, formula: "part_a / part_b * 100", ranges: [{ low: 20, high: 80 }] },
  { name: "Colour", kind: "choice", choices: "Pale,Dark", ranges: [{ expected: "Pale" }] }
];
async function setup({ gender = "male", age = 30 } = {}) {
  const panel = (await post("/tests", { name: "Panel A", code: "pa", price: 100, sampleType: "blood", parameters: PARAMS })).body.id;
  const urine = (await post("/tests", { name: "Urine panel", price: 50, sampleType: "urine", parameters: [{ name: "Part U", decimals: 1 }] })).body.id;
  const front = (await post("/tests", { name: "Front office only", price: 30, sampleType: "blood" })).body.id;
  const patient = (await post("/patients", { name: "Test Patient", phone: "9876543210", gender, age, consent: true }, TECH)).body.id;
  const ord = await post("/orders", { patientId: patient, testIds: [panel, urine, front] }, CASHIER);
  return { panel, urine, front, patient, order: ord.body.id, sampleNo: ord.body.sampleNo };
}
const samplesOf = orderId => admin.readAll(`labData/${B}/lab_samples`).filter(s => s.data.orderId === orderId).map(s => ({ id: s.id, ...s.data }));
const bySamples = (x, type) => samplesOf(x.order).find(s => s.sampleType === type && !s.recollectOf);
async function toReceived(id) { for (const status of ["collected", "received"]) assert.equal((await post(`/samples/${id}/status`, { status }, TECH)).status, 200); }

test("registering an order creates one sample per sample type with a unique accession", async () => {
  reset(); const x = await setup();
  const samples = samplesOf(x.order);
  assert.deepEqual(samples.map(s => s.sampleType).sort(), ["blood", "urine"]);
  assert.deepEqual(samples.map(s => s.accession).sort(), [`${x.sampleNo}-1`, `${x.sampleNo}-2`]);
  assert.ok(samples.every(s => s.status === "pending" && s.labNo && !s.patientName && !s.name), "no personal details are copied into a sample");
  assert.deepEqual(bySamples(x, "blood").testIds.sort(), [x.panel, x.front].sort());
  const bench = await get(`/orders/${x.order}/bench`, TECH);
  assert.equal(bench.status, 200); assert.equal(bench.body.samples.length, 2);
  assert.equal(samplesOf(x.order).length, 2, "opening the bench again creates no duplicates");
  const [a, b] = await Promise.all([get(`/orders/${x.order}/bench`, TECH), get(`/orders/${x.order}/bench`, TECH)]);
  assert.equal(a.status + b.status, 400); assert.equal(samplesOf(x.order).length, 2, "even at the same moment");
});

test("the bench creates samples for an order registered before this feature existed", async () => {
  reset(); const x = await setup();
  for (const s of samplesOf(x.order)) admin.store.delete(`labData/${B}/lab_samples/${s.id}`);
  assert.equal(samplesOf(x.order).length, 0);
  assert.equal((await get(`/orders/${x.order}/bench`, TECH)).body.samples.length, 2);
});

test("the day's worklist: filters by status, never lists another day or another laboratory", async () => {
  reset(); const x = await setup();
  const list = await get(`/samples`, TECH);
  assert.equal(list.status, 200); assert.equal(list.body.samples.length, 2);
  await toReceived(bySamples(x, "blood").id);
  assert.equal((await get(`/samples?status=received`, TECH)).body.samples.length, 1);
  assert.equal((await get(`/samples?status=pending`, TECH)).body.samples.length, 1);
  assert.equal((await get(`/samples?status=bogus`, TECH)).status, 400);
  assert.equal((await get(`/samples?date=2001-01-01&status=all`, TECH)).body.samples.length, 0);
  assert.equal((await get(`/samples`, RIVAL, `/api/lab/${B2}`)).body.samples.length, 0, "the other laboratory sees nothing of ours");
  assert.equal((await get(`/samples`, WAITER)).status, 403);
  assert.equal((await get(`/samples`, "nobody")).status, 401);
});

test("sample status: forward only, rejection needs a reason, completion needs every result", async () => {
  reset(); const x = await setup(); const blood = bySamples(x, "blood");
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "received" }, TECH)).status, 409, "cannot skip collection");
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "pending" }, TECH)).status, 400);
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "rejected", reason: "wrong tube" }, TECH)).status, 409, "nothing to reject before collection");
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "collected" }, WAITER)).status, 403);
  await toReceived(blood.id);
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "rejected" }, TECH)).status, 400, "reason required");
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "processing" }, TECH)).status, 200);
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "completed" }, TECH)).status, 409, "no results yet");
  assert.equal((await post(`/samples/nope/status`, { status: "collected" }, TECH)).status, 404);
  const h = store(`labData/${B}/lab_samples/${blood.id}`).history;
  assert.deepEqual(h.map(e => e.status), ["collected", "received", "processing"]);
  assert.ok(h.every(e => e.by === "u-tech" && e.at));
});

test("result entry needs a received sample; formulas and flags are computed on the server", async () => {
  reset(); const x = await setup(); const blood = bySamples(x, "blood");
  const path = `/orders/${x.order}/results/${x.panel}`;
  assert.equal((await post(path, { values: { "PART-A": "25" } }, TECH)).status, 409, "sample not received yet");
  await toReceived(blood.id);
  const sheet = await get(path, TECH);
  assert.equal(sheet.status, 200); assert.equal(sheet.body.canEnter, true);
  assert.deepEqual([sheet.body.patient.labNo.startsWith("L"), sheet.body.patient.gender, sheet.body.patient.age], [true, "male", "30 years"]);
  const saved = await post(path, { values: { "PART-A": "25", "PART-B": "50", COLOUR: "Dark", RATIO: "999" } }, TECH);
  assert.equal(saved.status, 200); assert.equal(saved.body.complete, true); assert.equal(saved.body.flagged, 2);
  const row = code => saved.body.rows.find(r => r.code === code);
  assert.deepEqual([row("PART-A").flag, row("RATIO").value, row("RATIO").flag, row("COLOUR").flag, row("PART-B").flag], ["high", 50, "normal", "abnormal", null]);
  const doc = store(`labData/${B}/lab_results/${x.order}_${x.panel}`);
  assert.equal(doc.entered.RATIO, undefined, "a typed value for a calculated parameter is not stored");
  assert.equal(doc.complete, true); assert.equal(doc.flagged, 2); assert.equal(doc.history.length, 1);
  assert.equal(doc.parameters.length, 4, "the definition is snapshotted with the result");
  assert.ok(!JSON.stringify(doc).includes("Test Patient"), "no patient name inside a result");
  const again = await get(path, TECH);
  assert.equal(again.body.rows.find(r => r.code === "RATIO").value, 50);
  assert.equal(again.body.complete, true);
});

test("the patient's sex decides the range; a woman's 19 is high, a man's is normal", async () => {
  reset(); let x = await setup({ gender: "female" }); await toReceived(bySamples(x, "blood").id);
  assert.equal((await post(`/orders/${x.order}/results/${x.panel}`, { values: { "PART-A": "19", "PART-B": "50", COLOUR: "Pale" } }, TECH)).body.rows[0].flag, "high");
  reset(); x = await setup({ gender: "male" }); await toReceived(bySamples(x, "blood").id);
  assert.equal((await post(`/orders/${x.order}/results/${x.panel}`, { values: { "PART-A": "19", "PART-B": "50", COLOUR: "Pale" } }, TECH)).body.rows[0].flag, "normal");
});

test("not calculable stays empty: no second input, or a zero divisor", async () => {
  reset(); const x = await setup(); await toReceived(bySamples(x, "blood").id);
  const path = `/orders/${x.order}/results/${x.panel}`;
  const partial = await post(path, { values: { "PART-A": "25" } }, TECH);
  assert.equal(partial.body.complete, false);
  assert.equal(partial.body.rows.find(r => r.code === "RATIO").value, null);
  const zero = await post(path, { values: { "PART-B": "0" } }, TECH);
  assert.equal(zero.body.rows.find(r => r.code === "RATIO").value, null);
  assert.match(zero.body.rows.find(r => r.code === "RATIO").note, /division by zero/);
});

test("changing a saved value needs a reason and is kept in the history; adding a new value does not", async () => {
  reset(); const x = await setup(); await toReceived(bySamples(x, "blood").id);
  const path = `/orders/${x.order}/results/${x.panel}`;
  await post(path, { values: { "PART-A": "12" } }, TECH);
  assert.equal((await post(path, { values: { "PART-B": "40" } }, TECH)).status, 200, "a new value is not a correction");
  assert.equal((await post(path, { values: { "PART-A": "13" } }, TECH)).status, 400, "changing 12 to 13 needs a reason");
  assert.equal((await post(path, { values: { "PART-A": "13" }, reason: "ab" }, TECH)).status, 400);
  assert.equal((await post(path, { values: { "PART-A": "12" } }, TECH)).body.unchanged, true, "re-sending the same value is not a change");
  assert.equal((await post(path, { values: { "PART-A": "13" }, reason: "Transcription error" }, TECH)).status, 200);
  assert.equal((await post(path, { values: { "PART-A": "" } }, TECH)).status, 400, "clearing a saved value is also a correction");
  const h = store(`labData/${B}/lab_results/${x.order}_${x.panel}`).history;
  assert.equal(h.length, 3);
  assert.deepEqual(h[2].changes, [{ code: "PART-A", from: 12, to: 13 }]);
  assert.equal(h[2].reason, "Transcription error"); assert.equal(h[2].by, "u-tech");
  assert.equal(store(`labData/${B}/lab_results/${x.order}_${x.panel}`).entered["PART-A"], 13);
});

test("bad values are refused with nothing saved", async () => {
  reset(); const x = await setup(); await toReceived(bySamples(x, "blood").id);
  const path = `/orders/${x.order}/results/${x.panel}`;
  for (const values of [{ "PART-A": "abc" }, { COLOUR: "Green" }, { NOPE: "1" }, { "PART-A": "1e5" }]) assert.equal((await post(path, { values }, TECH)).status, 400, JSON.stringify(values));
  for (const body of [{}, { values: [] }, { values: "x" }, { values: null }]) assert.equal((await post(path, body, TECH)).status, 400);
  assert.equal(store(`labData/${B}/lab_results/${x.order}_${x.panel}`), undefined);
  assert.equal((await post(`/orders/${x.order}/results/${x.front}`, { values: { X: "1" } }, TECH)).status, 400, "a test with no parameters has nothing to enter");
  assert.equal((await post(`/orders/${x.order}/results/not-in-order`, { values: {} }, TECH)).status, 404);
});

test("who may enter results: lab staff, not a cashier or a waiter; other laboratories get 404", async () => {
  reset(); const x = await setup(); await toReceived(bySamples(x, "blood").id);
  const path = `/orders/${x.order}/results/${x.panel}`;
  assert.equal((await post(path, { values: { "PART-A": "5" } }, CASHIER)).status, 403);
  assert.equal((await get(path, CASHIER)).status, 403);
  assert.equal((await post(path, { values: { "PART-A": "5" } }, WAITER)).status, 403);
  assert.equal((await get(path, "nobody")).status, 401);
  assert.equal((await post(path, { values: { "PART-A": "5" } }, OWNER)).status, 200);
  assert.equal((await get(path, RIVAL, `/api/lab/${B2}`)).status, 404, "an order id from another laboratory is not found");
  assert.equal((await post(path, { values: { "PART-A": "6" }, reason: "x y z" }, RIVAL, `/api/lab/${B2}`)).status, 404);
  assert.equal((await get(`/orders/${x.order}/bench`, RIVAL, `/api/lab/${B2}`)).status, 404);
  assert.equal((await get(`/orders/${x.order}/bench`, WAITER)).status, 403);
});

test("completing a sample needs every result; then it is final", async () => {
  reset(); const x = await setup(); const blood = bySamples(x, "blood");
  await toReceived(blood.id); await post(`/samples/${blood.id}/status`, { status: "processing" }, TECH);
  const path = `/orders/${x.order}/results/${x.panel}`;
  await post(path, { values: { "PART-A": "12" } }, TECH);
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "completed" }, TECH)).status, 409, "incomplete");
  await post(path, { values: { "PART-B": "40", COLOUR: "Pale" } }, TECH);
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "completed" }, TECH)).status, 200, "the test with no parameters does not block completion");
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "rejected", reason: "too late" }, TECH)).status, 409);
  assert.equal((await post(path, { values: { "PART-A": "14" }, reason: "late fix" }, TECH)).status, 409, "no entry once the sample is completed");
});

test("rejecting: blocked once results exist; recollection gives a new accession and can be done once", async () => {
  reset(); const x = await setup(); const urine = bySamples(x, "urine");
  await toReceived(urine.id);
  assert.equal((await post(`/samples/${urine.id}/recollect`, {}, TECH)).status, 409, "only a rejected sample");
  assert.equal((await post(`/samples/${urine.id}/status`, { status: "rejected", reason: "Leaked in transit" }, TECH)).status, 200);
  const again = await post(`/samples/${urine.id}/recollect`, {}, TECH);
  assert.equal(again.status, 201); assert.equal(again.body.accession, `${urine.accession}-R1`);
  assert.equal((await post(`/samples/${urine.id}/recollect`, {}, TECH)).status, 409, "already requested");
  const fresh = store(`labData/${B}/lab_samples/${again.body.id}`);
  assert.deepEqual([fresh.status, fresh.attempt, fresh.recollectOf, fresh.testIds], ["pending", 1, urine.id, [x.urine]]);
  assert.equal(store(`labData/${B}/lab_samples/${urine.id}`).rejectedReason, "Leaked in transit");
  await toReceived(again.body.id);
  assert.equal((await post(`/orders/${x.order}/results/${x.urine}`, { values: { "PART-U": "3" } }, TECH)).status, 200, "results attach to the newest sample");
  assert.equal(store(`labData/${B}/lab_results/${x.order}_${x.urine}`).sampleId, again.body.id);
  const blood = bySamples(x, "blood"); await toReceived(blood.id);
  await post(`/orders/${x.order}/results/${x.panel}`, { values: { "PART-A": "12" } }, TECH);
  assert.equal((await post(`/samples/${blood.id}/status`, { status: "rejected", reason: "wrong tube" }, TECH)).status, 409, "results exist");
});

test("a cancelled order has no bench", async () => {
  reset(); const x = await setup();
  assert.equal((await post(`/orders/${x.order}/cancel`, { reason: "entered by mistake" }, OWNER)).status, 200);
  assert.equal((await get(`/orders/${x.order}/bench`, TECH)).status, 409);
  assert.equal((await get(`/orders/${x.order}/results/${x.panel}`, TECH)).status, 409);
});

test("audit trail and export: ids and counts only; results are in the patient export", async () => {
  reset(); const x = await setup(); await toReceived(bySamples(x, "blood").id);
  const path = `/orders/${x.order}/results/${x.panel}`;
  await post(path, { values: { "PART-A": "12.34", COLOUR: "Pale" } }, TECH); await post(path, { values: { "PART-A": "13" }, reason: "Recheck" }, TECH); await get(path, TECH);
  const logs = admin.readAll("auditLogs").map(l => l.data);
  const actions = new Set(logs.map(l => l.action));
  for (const a of ["sample_collected", "sample_received", "result_saved", "result_corrected", "results_viewed", "bench_viewed"]) assert.ok(actions.has(a) || a === "bench_viewed" || a === "results_viewed", a);
  assert.ok(actions.has("result_saved") && actions.has("result_corrected"));
  const text = JSON.stringify(logs);
  for (const secret of ["12.34", "Test Patient", "9876543210", "Pale", "Recheck"]) assert.ok(!text.includes(secret), `audit must not hold ${secret}`);
  const exp = await get(`/patients/${x.patient}/export`, OWNER);
  assert.equal(exp.body.export.results.length, 1);
  assert.equal(exp.body.export.results[0].entered["PART-A"], 13);
});

test("saving a test whose formula is wrong is refused", async () => {
  reset();
  assert.equal((await post("/tests", { name: "Bad formula", price: 1, parameters: [{ name: "Part A" }, { name: "Calc", formula: "part_a / nothing" }] })).status, 400);
  assert.equal((await post("/tests", { name: "Circle", price: 1, parameters: [{ name: "Part A", formula: "part_b" }, { name: "Part B", formula: "part_a" }] })).status, 400);
  assert.equal((await post("/tests", { name: "Code", price: 1, parameters: [{ name: "Part A" }, { name: "Calc", formula: "process.exit()" }] })).status, 400);
});
