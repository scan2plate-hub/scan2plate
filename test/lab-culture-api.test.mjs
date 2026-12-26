// Synthetic fixtures only ("Part A", unit "u"). None of these numbers is a clinical value.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(13100, 100);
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

const B = "RST_LABM_AAAA", B2 = "RST_LABM_BBBB", API = `/api/lab/${B}`;
const SUPER = "t-super", OWNER = "t-owner", CASHIER = "t-cashier", TECH = "t-tech", WAITER = "t-waiter", RIVAL = "t-rival";
const ist = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

function reset() {
  admin.resetStore();
  for (const [t, uid] of [[SUPER, "u-super"], [OWNER, "u-owner"], [CASHIER, "u-cashier"], [TECH, "u-tech"], [WAITER, "u-waiter"], [RIVAL, "u-rival"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  for (const [id, owner] of [[B, "u-owner"], [B2, "u-rival"]]) admin.seed(`restaurants/${id}`, { restaurantName: "Lab", businessType: "laboratory", productId: "laboratory", adminUid: owner, subscriptionStatus: "active", subscriptionEnd: new Date(Date.now() + 30 * 864e5).toISOString() });
  admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-tech_" + B, { uid: "u-tech", businessId: B, role: "staff", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
const post = (path, body, token = OWNER, api = API) => call("POST", api + path, body, token);
const get = (path, token = OWNER, api = API) => call("GET", api + path, undefined, token);
const store = path => admin.store.get(path);
const sa = (method, path, body) => call(method, `/api/superadmin${path}`, body, SUPER);
// Synthetic only: made-up organism and antibiotic names and made-up thresholds. None of this is clinical.
const MIC = "MIC (Broth Microdilution)", STD = "Other (laboratory-defined)";
const BP = { organismId: "", antibioticId: "", testingMethod: MIC, standard: STD, standardVersion: "demo 2000", micSMax: 4, micRMin: 16 };
const drug = (id, name, extra = {}) => ({ antibioticId: id, antibioticName: name, testingMethod: MIC, micValue: "", sir: "", ...extra });

async function setup() {
  reset();
  for (const k of ["specimens", "organisms", "antibiotics"]) assert.equal((await sa("POST", `/lab-culture/${k}/starter`, {})).status, 200);
  const ref = (await get("/culture/reference")).body;
  const t = (await post("/tests", { name: "Culture and sensitivity (demo)", price: 300, sampleType: "urine" })).body.id;
  const p = (await post("/patients", { name: "Test Patient", phone: "9876543210", gender: "female", age: 30, consent: true }, TECH)).body.id;
  return { ref, t, p, org: ref.organisms.find(o => o.name === "Escherichia coli"), drugA: ref.antibiotics.find(a => a.displayName === "Gentamicin"), drugB: ref.antibiotics.find(a => a.displayName === "Meropenem"), spec: ref.specimens.find(s => s.name === "Urine") };
}
async function received(x) {
  const o = await post("/orders", { patientId: x.p, testIds: [x.t], payment: { mode: "cash" } }, CASHIER);
  for (const s of admin.readAll(`labData/${B}/lab_samples`).filter(s => s.data.orderId === o.body.id)) for (const status of ["collected", "received"]) await post(`/samples/${s.id}/status`, { status }, TECH);
  return o.body.id;
}

test("platform lists: only Super Admin edits them, the starter adds what is missing and never overwrites, a laboratory reads only active ones", async () => {
  reset();
  assert.equal((await call("POST", "/api/superadmin/lab-culture/organisms", { name: "X" }, OWNER)).status === 200, false, "a lab owner is not Super Admin");
  const a = await sa("POST", "/lab-culture/organisms/starter", {}); assert.equal(a.body.added, 20);
  assert.equal((await sa("POST", "/lab-culture/organisms/starter", {})).body.added, 0, "again adds nothing");
  assert.equal((await sa("POST", "/lab-culture/organisms", { name: "Escherichia coli", gramReaction: "Gram Negative", notes: "ignored" })).status, 200, "an edit of an existing item");
  assert.equal((await sa("POST", "/lab-culture/organisms", { name: "" })).status, 400);
  assert.equal((await sa("POST", "/lab-culture/nonsense", { name: "x" })).status, 404);
  const ecoli = (await sa("GET", "/lab-culture")).body.organisms.find(o => o.name === "Escherichia coli");
  await sa("POST", `/lab-culture/organisms/${ecoli.id}/active`, { active: false });
  assert.equal((await get("/culture/reference")).body.organisms.some(o => o.id === ecoli.id), false, "inactive items are hidden from laboratories");
  assert.equal((await get("/culture/reference", TECH)).status, 200); assert.equal((await get("/culture/reference", WAITER)).status, 403);
});

test("breakpoints and panels: manager only, validated, versioned, per laboratory; nothing is pre-filled", async () => {
  const x = await setup();
  assert.deepEqual((await get("/culture/breakpoints")).body.breakpoints, [], "no breakpoint numbers ship");
  assert.deepEqual((await get("/culture/panels")).body.panels, []);
  const good = { ...BP, organismId: x.org.id, antibioticId: x.drugA.id };
  assert.equal((await post("/culture/breakpoints", good, TECH)).status, 403);
  for (const bad of [{ ...good, organismId: "" }, { ...good, standardVersion: "" }, { ...good, micSMax: 20 }, { ...good, micRMin: null }, { ...good, micSMax: null, micRMin: null }, { ...good, micSMax: "abc" }]) assert.equal((await post("/culture/breakpoints", bad)).status, 400, JSON.stringify(bad));
  const made = await post("/culture/breakpoints", good); assert.equal(made.status, 201);
  assert.equal((await post("/culture/breakpoints", { ...good, micSMax: 2 })).status, 200); assert.equal(store(`labData/${B}/lab_breakpoints/${made.body.id}`).version, 2);
  assert.equal((await post("/culture/panels", { name: "Empty", antibioticIds: [] })).status, 400);
  assert.equal((await post("/culture/panels", { name: "Urine panel", specimenId: x.spec.id, gramReaction: "Gram Negative", antibioticIds: [x.drugA.id, x.drugB.id] })).status, 201);
  assert.equal((await get("/culture/panels", OWNER, `/api/lab/${B2}`).catch(() => ({ status: 0 }))).status === 200, false);
  assert.deepEqual((await get("/culture/breakpoints", RIVAL, `/api/lab/${B2}`)).body.breakpoints, [], "another laboratory sees none of it");
});

test("the whole culture flow: set up, enter (auto S/I/R from the lab's own breakpoint), verify, approve, report, lock, amend", async () => {
  const x = await setup(), A = `/culture/tests/${x.t}`;
  assert.equal((await post("/culture/breakpoints", { ...BP, organismId: x.org.id, antibioticId: x.drugA.id })).status, 201);
  const o = await received({ ...x });   // before the test is a culture test: refused below
  assert.equal((await get(`/orders/${o}/culture/${x.t}`)).status, 409, "not a culture test yet");
  assert.equal((await post(A, { culture: true }, TECH)).status, 403); assert.equal((await post(A, { culture: true })).status, 200);
  const entry = (extra = {}) => ({ specimenId: x.spec.id, specimenName: "Urine", cultureResult: "Growth Detected", colonyCount: "100000", colonyCountUnit: "CFU/mL", organisms: [{ organismId: x.org.id, organismName: "Escherichia coli", sensitivities: [drug(x.drugA.id, "Gentamicin", { micValue: "2" }), drug(x.drugB.id, "Meropenem", { sir: "S" })] }], ...extra });
  const path = `/orders/${o}/culture/${x.t}`;
  assert.equal((await post(path, { culture: entry({ cultureResult: "Made up" }) })).body.complete, false, "an unknown result is dropped, so the result is missing");
  const bad = await post(path, { culture: entry({ organisms: [{ organismName: "E", sensitivities: [drug("a", "A", { micValue: "abc" })] }] }) }); assert.equal(bad.status, 400);
  assert.equal((await post(path, { culture: entry() }, WAITER)).status, 403);
  const saved = await post(path, { culture: entry() }); assert.equal(saved.status, 200, JSON.stringify(saved.body)); assert.equal(saved.body.complete, true);
  const row = store(`labData/${B}/lab_results/${o}_${x.t}`).culture.organisms[0].sensitivities;
  assert.deepEqual([row[0].sir, row[0].auto, row[0].standardVersion], ["S", true, "demo 2000"], "filled from the laboratory's own breakpoint");
  assert.deepEqual([row[1].sir, row[1].auto], ["S", false], "a drug with no breakpoint keeps exactly what the technician chose");
  assert.equal((await post(path, { culture: entry() })).body.unchanged, true);
  // a saved result needs a reason to change; a hand-chosen result that disagrees with the breakpoint is kept and recorded
  assert.equal((await post(path, { culture: entry({ colonyCount: "50000" }) })).status, 400);
  const over = await post(path, { culture: entry({ organisms: [{ organismId: x.org.id, organismName: "Escherichia coli", sensitivities: [drug(x.drugA.id, "Gentamicin", { micValue: "2", sir: "R" })] }] }), reason: "re-read plate" });
  assert.equal(over.status, 200); assert.equal(over.body.overrides.length, 1); assert.equal(store(`labData/${B}/lab_results/${o}_${x.t}`).culture.organisms[0].sensitivities[0].sir, "R");
  assert.equal((await post(path, { culture: entry(), reason: "back" })).status, 200);
  // verify and approve use the ordinary review steps
  assert.equal((await post(`/orders/${o}/results/${x.t}/verify`, {}, TECH)).status, 200); assert.equal((await post(`/orders/${o}/results/${x.t}/approve`, {})).status, 200);
  assert.equal((await post(path, { culture: entry({ colonyCount: "1" }), reason: "late" })).status, 409, "approved = locked");
  // the report carries it, escaped, with the legend
  assert.equal((await post("/settings/report", { labName: "Culture Lab", signatories: [{ name: "Dr Signer" }] })).status, 200);
  const rep = await post(`/orders/${o}/report`, {}); assert.equal(rep.status, 201, JSON.stringify(rep.body));
  const content = store(`labData/${B}/lab_reports/${o}_r1`).content, t = content.tests[0];
  assert.deepEqual(t.rows, []); assert.equal(t.culture.organisms[0].name, "Escherichia coli"); assert.deepEqual(t.culture.organisms[0].drugs.map(d => d.mark), ["S", "S"]);
  const { renderReportHtml } = await import("../public/js/lab-report-core.js");
  const html = renderReportHtml({ ...content, tests: [{ ...t, culture: { ...t.culture, comments: "<img src=x onerror=alert(1)>" } }] }, { reportNo: "T/1", revision: 1, issuedOn: "2000-01-01", qrSvg: "", current: true });
  assert.ok(html.includes("Organism isolated") && html.includes("S - SENSITIVE") && !html.includes("<img src=x"), "rendered and escaped");
  // an approver amends with a reason; the approved version is kept; a new report revision follows
  assert.equal((await post(`${path}/amend`, { culture: entry({ colonyCount: "2" }) }, TECH)).status, 403);
  assert.equal((await post(`${path}/amend`, { culture: entry({ colonyCount: "2" }) })).status, 400, "reason needed");
  assert.equal((await post(`${path}/amend`, { culture: entry({ colonyCount: "2" }), reason: "typing error" })).status, 200);
  const after = store(`labData/${B}/lab_results/${o}_${x.t}`); assert.equal(after.status, "entered"); assert.equal(after.revisions.length, 1);
  // another laboratory cannot reach any of it
  assert.equal((await get(`/orders/${o}/culture/${x.t}`, RIVAL, `/api/lab/${B2}`)).status === 200, false);
  assert.equal((await get(path, RIVAL)).status === 200, false);
});

test("a sample for a culture test cannot be completed before a result is entered", async () => {
  const x = await setup(); await post(`/culture/tests/${x.t}`, { culture: true });
  const o = await received({ ...x }), sample = admin.readAll(`labData/${B}/lab_samples`).find(s => s.data.orderId === o);
  assert.equal((await post(`/samples/${sample.id}/status`, { status: "completed" }, TECH)).status, 409);
});
