// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(10700, 100);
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

const B = "RST_LABE_AAAA", B2 = "RST_LABE_BBBB", API = `/api/lab/${B}`;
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
  { name: "Part A", unit: "u", decimals: 1, ranges: [{ sex: "male", ageMinDays: 6570, low: 10, high: 20 }] },
  { name: "Part B", unit: "u", decimals: 1 },
  { name: "Ratio", decimals: 2, formula: "part_a / part_b * 100" }
];
const DESIGN = { labName: "Demo Test Laboratory", address: "1 Example Road", phone: "0000000000", signatories: [{ name: "Dr Example", qualification: "MD (Pathology)", regNo: "R-1" }, { name: "Dr Second" }] };
const settle = async () => (await post("/settings/report", DESIGN)).status;
async function setup(name = "Test Patient") {
  const panel = (await post("/tests", { name: "Panel A", price: 100, sampleType: "blood", parameters: PARAMS })).body.id;
  const urine = (await post("/tests", { name: "Urine panel", price: 50, sampleType: "urine", parameters: [{ name: "Part U", decimals: 1 }] })).body.id;
  const patient = (await post("/patients", { name, phone: "9876543210", gender: "male", age: 30, consent: true }, TECH)).body.id;
  const ord = await post("/orders", { patientId: patient, testIds: [panel, urine] }, CASHIER);
  const samples = admin.readAll(`labData/${B}/lab_samples`).filter(s => s.data.orderId === ord.body.id).map(s => ({ id: s.id, ...s.data }));
  for (const s of samples) for (const status of ["collected", "received"]) await post(`/samples/${s.id}/status`, { status }, TECH);
  return { panel, urine, patient, order: ord.body.id };
}
const enter = (x, values = { "PART-A": "25", "PART-B": "50" }, token = TECH) => post(`/orders/${x.order}/results/${x.panel}`, { values }, token);
const res = (x, verb, body = {}, token = OWNER) => post(`/orders/${x.order}/results/${x.panel}/${verb}`, body, token);
const resDoc = x => store(`labData/${B}/lab_results/${x.order}_${x.panel}`);
async function approved(x) { await enter(x); assert.equal((await res(x, "verify", {}, TECH)).status, 200); assert.equal((await res(x, "approve")).status, 200); }

test("report design: manager sets it, lab staff may read it, bad logos and addresses are refused", async () => {
  reset();
  const none = await get("/settings/report", TECH);
  assert.equal(none.body.configured, false); assert.equal(none.body.settings.labName, "Lab", "defaults to the business name; nothing invented");
  assert.deepEqual(none.body.settings.signatories, []);
  assert.equal((await post("/settings/report", DESIGN, TECH)).status, 403);
  assert.equal((await post("/settings/report", DESIGN, CASHIER)).status, 403);
  assert.equal((await get("/settings/report", WAITER)).status, 403);
  assert.equal((await post("/settings/report", { ...DESIGN, logo: "https://example.com/l.png" })).status, 400);
  assert.equal((await post("/settings/report", { ...DESIGN, labName: "" })).status, 400);
  assert.equal(await settle(), 200);
  const back = await get("/settings/report", CASHIER);
  assert.equal(back.body.configured, true); assert.equal(back.body.settings.signatories[1].name, "Dr Second");
  assert.equal((await post("/settings/report", DESIGN, RIVAL, `/api/lab/${B2}`)).status, 200, "the other laboratory has its own settings");
  assert.equal((await get("/settings/report", OWNER)).body.settings.labName, "Demo Test Laboratory", "and they do not mix");
});

test("verify needs a complete result, approve needs a verified one; who may do which", async () => {
  reset(); const x = await setup();
  assert.equal((await res(x, "verify", {}, TECH)).status, 404, "nothing saved yet");
  await enter(x, { "PART-A": "25" });
  assert.equal((await res(x, "verify", {}, TECH)).status, 409, "incomplete");
  await enter(x, { "PART-B": "50" });
  assert.equal((await res(x, "approve", {}, OWNER)).status, 409, "cannot skip verification");
  assert.equal((await res(x, "verify", {}, CASHIER)).status, 403);
  assert.equal((await res(x, "verify", {}, WAITER)).status, 403);
  assert.equal((await res(x, "verify", {}, "nobody")).status, 401);
  assert.equal((await res(x, "verify", {}, TECH)).status, 200);
  assert.equal((await res(x, "verify", {}, TECH)).status, 409, "already verified");
  assert.equal((await res(x, "approve", {}, TECH)).status, 403, "a technician cannot approve");
  assert.equal((await res(x, "approve", {}, RIVAL)).status, 404, "an outsider does not even learn the order exists");
  assert.equal((await res(x, "approve")).status, 200);
  assert.equal((await res(x, "approve")).status, 409, "already approved");
  const d = resDoc(x); assert.deepEqual([d.status, d.verifiedBy, d.approvedBy], ["approved", "u-tech", "u-owner"]);
  assert.deepEqual(d.history.slice(-2).map(h => h.action), ["verified", "approved"]);
});

test("tenant isolation for review and reports", async () => {
  reset(); const x = await setup(); await settle(); await approved(x);
  const other = `/api/lab/${B2}`;
  assert.equal((await post(`/orders/${x.order}/results/${x.panel}/verify`, {}, RIVAL, other)).status, 404);
  assert.equal((await post(`/orders/${x.order}/report`, {}, RIVAL, other)).status, 404, "our order does not exist in their laboratory");
  assert.equal((await get(`/orders/${x.order}/reports`, RIVAL, other)).body.reports.length, 0);
  assert.equal((await get(`/orders/${x.order}/reports/1`, RIVAL, other)).status, 404);
});

test("changing a verified result withdraws the verification; an approved result is locked until amended", async () => {
  reset(); const x = await setup(); await enter(x); await res(x, "verify", {}, TECH);
  assert.equal((await enter(x, { "PART-A": "26" })).status, 400, "a correction needs a reason");
  assert.equal((await post(`/orders/${x.order}/results/${x.panel}`, { values: { "PART-A": "26" }, reason: "Recheck" }, TECH)).status, 200);
  assert.equal(resDoc(x).status, "entered"); assert.equal(resDoc(x).verifiedBy, "");
  await res(x, "verify", {}, TECH); await res(x, "approve");
  assert.equal((await post(`/orders/${x.order}/results/${x.panel}`, { values: { "PART-A": "27" }, reason: "Late change" }, TECH)).status, 409, "locked");
  assert.equal((await post(`/orders/${x.order}/results/${x.panel}`, { values: { "PART-A": "27" }, reason: "Late change" }, OWNER)).status, 409, "locked even for the owner on the normal route");
  const amendPath = `/orders/${x.order}/results/${x.panel}/amend`;
  assert.equal((await post(amendPath, { values: { "PART-A": "27" }, reason: "Late change" }, TECH)).status, 403, "only an approver amends");
  assert.equal((await post(amendPath, { values: { "PART-A": "27" } })).status, 400, "a reason is always needed");
  assert.equal((await post(`/orders/${x.order}/results/nope/amend`, { values: {}, reason: "x y z" })).status, 404);
  assert.equal((await post(amendPath, { values: { "PART-A": "27" }, reason: "Instrument recalibrated" })).status, 200);
  const d = resDoc(x);
  assert.deepEqual([d.status, d.revision, d.approvedBy, d.entered["PART-A"]], ["entered", 1, "", 27]);
  assert.equal(d.revisions.length, 1); assert.equal(d.revisions[0].entered["PART-A"], 26, "the signed-off version is kept");
  assert.equal(d.revisions[0].approvedBy, "u-owner");
  assert.equal(d.history.at(-1).amended, true); assert.equal(d.history.at(-1).reason, "Instrument recalibrated");
  assert.ok(d.createdAt && d.createdBy, "creation details survive every save");
});

test("remarks are saved with the result, and changing them counts as a change", async () => {
  reset(); const x = await setup();
  await post(`/orders/${x.order}/results/${x.panel}`, { values: { "PART-A": "25", "PART-B": "50" }, remarks: "Sample slightly haemolysed" }, TECH);
  assert.equal(resDoc(x).remarks, "Sample slightly haemolysed");
  assert.equal((await post(`/orders/${x.order}/results/${x.panel}`, { values: {}, remarks: "Different" }, TECH)).status, 400, "changing saved remarks needs a reason");
  assert.equal((await post(`/orders/${x.order}/results/${x.panel}`, { values: {}, remarks: "Sample slightly haemolysed" }, TECH)).body.unchanged, true);
  assert.equal((await get(`/orders/${x.order}/results/${x.panel}`, TECH)).body.remarks, "Sample slightly haemolysed");
});

test("two-person approval can be required by the laboratory", async () => {
  reset(); const x = await setup(); await post("/settings/report", { ...DESIGN, twoPersonApproval: true });
  admin.seed("memberships/u-mgr_" + B, { uid: "u-mgr", businessId: B, role: "manager", status: "active" }); admin.authUsers.set("t-mgr", { uid: "u-mgr", email: "m@example.com" });
  await enter(x); assert.equal((await res(x, "verify", {}, OWNER)).status, 200);
  assert.equal((await res(x, "approve", {}, OWNER)).status, 403, "the verifier cannot also approve");
  assert.equal((await res(x, "approve", {}, "t-mgr")).status, 200, "a different approver can");
});

test("issuing a report: needs the design, a signatory and an approved result; number format; pending tests listed", async () => {
  reset(); const x = await setup();
  assert.equal((await post(`/orders/${x.order}/report`, {})).status, 409, "no design yet");
  await post("/settings/report", { labName: "Demo Test Laboratory", signatories: [] });
  assert.equal((await post(`/orders/${x.order}/report`, {})).status, 409, "no signatory");
  await settle();
  assert.equal((await post(`/orders/${x.order}/report`, {})).status, 409, "nothing approved");
  await approved(x);
  assert.equal((await post(`/orders/${x.order}/report`, {}, TECH)).status, 403, "a technician cannot issue");
  assert.equal((await post(`/orders/${x.order}/report`, {}, CASHIER)).status, 403);
  const issued = await post(`/orders/${x.order}/report`, { signatoryId: "s2" });
  assert.equal(issued.status, 201); assert.match(issued.body.reportNo, /^RPT\/\d{4}-\d{2}\/000001$/); assert.equal(issued.body.revision, 1); assert.match(issued.body.token, /^[a-f0-9]{32}$/);
  const doc = store(`labData/${B}/lab_reports/${x.order}_r1`);
  assert.equal(doc.content.signatory.name, "Dr Second", "the chosen signatory");
  assert.deepEqual(doc.content.tests.map(t => t.name), ["Panel A"]);
  assert.deepEqual(doc.content.pending, ["Urine panel"], "the unapproved test is listed as pending");
  assert.deepEqual(doc.content.tests[0].rows.map(r => [r.name, r.value, r.flag]), [["Part A", "25.0", "H"], ["Part B", "50.0", ""], ["Ratio", "50.00", ""]]);
  assert.equal(doc.content.patient.name, "Test Patient"); assert.equal(doc.content.patient.age, "30 years");
  assert.equal((await post(`/orders/${x.order}/report`, { signatoryId: "s2" })).status, 409, "an identical report is not issued twice");
  const resigned = await post(`/orders/${x.order}/report`, { signatoryId: "s1" });
  assert.equal(resigned.body.revision, 2, "a different signatory is a real change, so a new revision");
});

test("a changed result makes revision 2 under the same number; the first revision is unchanged and marked superseded", async () => {
  reset(); const x = await setup(); await settle(); await approved(x);
  const r1 = (await post(`/orders/${x.order}/report`, {})).body;
  await post("/settings/report", { ...DESIGN, labName: "Renamed Laboratory" });
  assert.equal(store(`labData/${B}/lab_reports/${x.order}_r1`).content.lab.name, "Demo Test Laboratory", "a later settings change never rewrites an issued report");
  await post(`/orders/${x.order}/results/${x.panel}/amend`, { values: { "PART-A": "12" }, reason: "Transcription error" });
  assert.equal((await post(`/orders/${x.order}/report`, {})).status, 409, "the amended result is not approved yet, so the report would be unchanged");
  await res(x, "verify", {}, TECH); await res(x, "approve");
  const r2 = await post(`/orders/${x.order}/report`, {});
  assert.equal(r2.status, 201); assert.equal(r2.body.revision, 2); assert.equal(r2.body.reportNo, r1.reportNo, "same number for every revision");
  assert.equal(store(`labData/${B}/lab_reports/${x.order}_r1`).supersededBy, 2);
  assert.equal(store(`labData/${B}/lab_reports/${x.order}_r1`).content.tests[0].rows[0].value, "25.0", "revision 1 still shows what was issued");
  assert.equal(store(`labData/${B}/lab_reports/${x.order}_r2`).content.tests[0].rows[0].value, "12.0");
  const list = (await get(`/orders/${x.order}/reports`, CASHIER)).body.reports;
  assert.deepEqual(list.map(r => [r.revision, r.current]), [[1, false], [2, true]]);
  const second = await setup("Another Person"); await approved(second);
  assert.match((await post(`/orders/${second.order}/report`, {})).body.reportNo, /000002$/, "the next order gets the next number: revisions do not use one up");
});

test("two people issuing at the same moment make one report, not two", async () => {
  reset(); const x = await setup(); await settle(); await approved(x);
  const [a, b] = await Promise.all([post(`/orders/${x.order}/report`, {}), post(`/orders/${x.order}/report`, {})]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  assert.equal(admin.readAll(`labData/${B}/lab_reports`).length, 1);
});

test("reading reports: lab staff only, one revision at a time, logged by id", async () => {
  reset(); const x = await setup(); await settle(); await approved(x); await post(`/orders/${x.order}/report`, {});
  assert.equal((await get(`/orders/${x.order}/reports/1`, WAITER)).status, 403);
  assert.equal((await get(`/orders/${x.order}/reports/1`, "nobody")).status, 401);
  assert.equal((await get(`/orders/${x.order}/reports/9`, TECH)).status, 404);
  assert.equal((await get(`/orders/${x.order}/reports/abc`, TECH)).status, 400);
  const r = await get(`/orders/${x.order}/reports/1`, CASHIER);
  assert.equal(r.status, 200); assert.equal(r.body.report.content.patient.name, "Test Patient"); assert.equal(r.body.report.current, true);
  const logs = JSON.stringify(admin.readAll("auditLogs").map(l => l.data));
  assert.ok(logs.includes("report_issued") && logs.includes("report_viewed") && logs.includes("result_approved"));
  for (const secret of ["Test Patient", "9876543210", "25.0", "Dr Example"]) assert.ok(!logs.includes(secret), `audit must not hold ${secret}`);
});

test("public check: no login, says only that the report is genuine and current; nothing about the patient", async () => {
  reset(); const x = await setup(); await settle(); await approved(x);
  const { token, reportNo } = (await post(`/orders/${x.order}/report`, {})).body;
  const ok = await call("GET", `/api/lab-verify/${token}`);
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.body).sort(), ["current", "issuedOn", "labName", "reportNo", "revision", "supersededByRevision", "valid"]);
  assert.deepEqual([ok.body.valid, ok.body.current, ok.body.reportNo, ok.body.labName, ok.body.revision], [true, true, reportNo, "Demo Test Laboratory", 1]);
  const text = JSON.stringify(ok.body);
  for (const secret of ["Test Patient", "9876543210", "25.0", "L0000", "Dr Example", "PART"]) assert.ok(!text.includes(secret), secret);
  for (const bad of ["abc", "0".repeat(32), "G".repeat(32), "..%2Fetc%2Fpasswd", "a".repeat(33)]) assert.equal((await call("GET", `/api/lab-verify/${bad}`)).status, 404, bad);
  await post(`/orders/${x.order}/results/${x.panel}/amend`, { values: { "PART-A": "12" }, reason: "Fix" }); await res(x, "verify", {}, TECH); await res(x, "approve");
  await post(`/orders/${x.order}/report`, {});
  const old = await call("GET", `/api/lab-verify/${token}`);
  assert.deepEqual([old.body.valid, old.body.current, old.body.supersededByRevision], [true, false, 2], "the old report is still genuine but no longer current");
  const browserRead = admin.store.get(`labVerify/${token}`); assert.ok(browserRead.businessId, "the index document exists server-side only");
});

test("an order that already has results cannot be cancelled, so a report never exists for a void bill", async () => {
  reset(); const x = await setup(); await settle(); await approved(x);
  const cancel = await post(`/orders/${x.order}/cancel`, { reason: "entered by mistake" });
  assert.equal(cancel.status, 409); assert.match(cancel.body.error, /Results have already been entered/);
  assert.equal((await post(`/orders/${x.order}/report`, {})).status, 201, "the report is unaffected");
});

test("layout and paper (Phase C): saved with the design, kept with each issued report, never part of the frozen results; prefix numbers new reports", async () => {
  reset(); const x = await setup(); await approved(x);
  assert.equal((await post("/settings/report", { ...DESIGN, template: "nope" })).status, 400);
  assert.equal((await post("/settings/report", { ...DESIGN, paper: "B9" })).status, 400);
  assert.equal((await post("/settings/report", { ...DESIGN, accent: "red" })).status, 400);
  assert.equal((await get("/settings/report", OWNER)).body.settings.template, "standard", "an unset design reads as the standard layout");
  assert.equal((await post("/settings/report", { ...DESIGN, template: "hospital-style", paper: "A5", accent: "#112233", reportPrefix: "lab7", showQr: false })).status, 200);
  const saved = (await get("/settings/report", CASHIER)).body.settings;
  assert.deepEqual([saved.template, saved.paper, saved.accent, saved.reportPrefix, saved.showQr], ["hospital-style", "A5", "#112233", "LAB7", false]);
  const issued = await post(`/orders/${x.order}/report`, { signatoryId: "s1" });
  assert.match(issued.body.reportNo, /^LAB7\/\d{4}-\d{2}\/000001$/);
  const doc = store(`labData/${B}/lab_reports/${x.order}_r1`);
  assert.deepEqual([doc.design.template, doc.design.paper], ["hospital-style", "A5"]);
  assert.equal(JSON.stringify(doc.content).includes("hospital-style"), false, "layout is not in the frozen content, so changing it cannot create a revision or alter a result");
  // the lab changes its layout later: the issued report still reports the layout it was issued with
  await post("/settings/report", { ...DESIGN, template: "minimal-clinical", paper: "Letter", reportPrefix: "NEW" });
  const again = (await get(`/orders/${x.order}/reports/1`)).body.report;
  assert.deepEqual([again.design.template, again.design.paper], ["hospital-style", "A5"]);
  assert.equal((await post(`/orders/${x.order}/report`, { signatoryId: "s1" })).status, 409, "a layout change alone is not a new revision");
  // a report saved before layouts existed reads as the standard layout
  admin.store.set(`labData/${B}/lab_reports/${x.order}_r1`, { ...doc, design: undefined });
  assert.equal((await get(`/orders/${x.order}/reports/1`)).body.report.design.template, "standard");
});
