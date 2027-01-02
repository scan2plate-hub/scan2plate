import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 650);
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
  method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, body: await r.json() }));

const A = "RST_HOSP_AAAA", B = "RST_HOSP_BBBB";
const USERS = { pharm: "t-pharm", owner: "t-owner", doctor: "t-doctor", doctor2: "t-doctor2", stranger: "t-stranger", nurse: "t-nurse", recep: "t-recep", mgr: "t-mgr", bdoc: "t-bdoc" };
const ist = n => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const DX = "Acute pharyngitis SECRETDIAGNOSIS", MED = "Paracetamol SECRETMEDICINE";
let x;

async function reset(over = {}) {
  admin.resetStore();
  for (const [name, t] of Object.entries(USERS)) admin.authUsers.set(t, { uid: `u-${name}`, email: `${name}@example.com` });
  for (const id of [A, B]) admin.seed(`restaurants/${id}`, { restaurantName: id, businessType: "hospital", productId: "hospital", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: ist(200), ...(id === A ? over : {}) });
  const member = (uid, biz, hospitalRole) => admin.seed(`memberships/${uid}_${biz}`, { uid, businessId: biz, role: HOSPITAL_BASE_ROLE[hospitalRole], hospitalRole, status: "active" });
  member("u-doctor", A, "doctor"); member("u-doctor2", A, "doctor"); member("u-nurse", A, "nurse"); member("u-recep", A, "receptionist"); member("u-mgr", A, "hospital_manager"); member("u-bdoc", B, "doctor");
  const api = (m, p, b, w) => call(m, `/api/hospital/${A}${p}`, b, USERS[w]);
  // Dr Rao is linked to doctor 1's login, Dr Iyer to nobody.
  const rao = (await api("POST", "/doctors", { name: "Rao", speciality: "ENT", fee: 500, registrationNumber: "BMC 12345", userUid: "u-doctor" }, "mgr")).body.id;
  const iyer = (await api("POST", "/doctors", { name: "Iyer", speciality: "Ortho", fee: 800 }, "mgr")).body.id;
  const pid = (await api("POST", "/patients", { name: "Sita Devi", phone: "9876543210", gender: "female", age: 34, consent: true }, "recep")).body.id;
  const pid2 = (await api("POST", "/patients", { name: "Ramesh Kumar", phone: "9876500000", gender: "male", age: 60, consent: true }, "recep")).body.id;
  const v1 = (await api("POST", "/visits", { patientId: pid, doctorId: rao }, "recep")).body.id;
  const v2 = (await api("POST", "/visits", { patientId: pid2, doctorId: iyer }, "recep")).body.id;
  x = { api, rao, iyer, pid, pid2, v1, v2 };
  return x;
}


const TODAY = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const month = n => { const d = new Date(`${TODAY}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
async function setup() {
  await reset();
  admin.seed(`memberships/u-pharm_${A}`, { uid: "u-pharm", businessId: A, role: "staff", hospitalRole: "pharmacist", status: "active" });
  const ph = (m, p, b, w = "pharm") => x.api(m, `/pharmacy${p}`, b, w);
  const drug = (await ph("POST", "/drugs", { name: "Paracetamol", strength: "500 mg", form: "tablet", reorderLevel: 20, gstPercent: 12 })).body.id;
  const ctrl = (await ph("POST", "/drugs", { name: "Tramadol", form: "tablet", isScheduleH: true, isNarcotic: true })).body.id;
  const w = (await x.api("POST", "/wards", { name: "General", bedChargePerDay: 0 }, "mgr")).body.id, bed = (await x.api("POST", "/beds", { wardId: w, bedNo: "G-1" }, "mgr")).body.id;
  const adm = (await x.api("POST", "/admissions", { patientId: x.pid, bedId: bed, doctorId: x.rao }, "recep")).body.id;
  return { ph, drug, ctrl, adm };
}
const receive = (ph, drugId, o = {}) => ph("POST", "/batches", { drugId, batchNo: "b1", expiry: month(12), quantity: 100, rate: 2, costRate: 1, mrp: 3, supplier: "Acme", invoiceNo: "INV-1", ...o });
const batch = id => admin.store.get(`hospitalData/${A}/hospital_batches/${id}`);

test("pharmacy is for the pharmacist, the owner and nobody else; the browser cannot read stock", async () => {
  const { ph } = await setup();
  for (const who of ["recep", "nurse", "doctor", "mgr"]) assert.equal((await ph("GET", "/drugs", undefined, who)).status, 403, who);
  assert.equal((await ph("GET", "/drugs")).status, 200);
  assert.equal((await call("GET", `/api/hospital/${B}/pharmacy/drugs`, null, USERS.doctor)).status, 404);
  assert.ok(![...admin.store.keys()].some(k => /^restaurants\/[^/]+\/hospital_(drugs|batches|dispenses|stock_events)/.test(k)));
});

test("drug master: validated, and the same name, strength and form cannot be listed twice", async () => {
  const { ph } = await setup();
  assert.equal((await ph("POST", "/drugs", { name: "P" })).status, 400);
  assert.equal((await ph("POST", "/drugs", { name: "Crocin", form: "powder" })).status, 400);
  assert.equal((await ph("POST", "/drugs", { name: "paracetamol", strength: "500 mg", form: "tablet" })).status, 409);
  assert.equal((await ph("POST", "/drugs", { name: "Paracetamol", strength: "650 mg", form: "tablet" })).status, 201);
});

test("goods received: needs batch, a real expiry and a selling rate; expired stock is refused; a repeat adds to the same batch", async () => {
  const { ph, drug } = await setup();
  assert.equal((await receive(ph, drug, { expiry: "" })).status, 400, "no expiry, no stock");
  assert.equal((await receive(ph, drug, { expiry: month(-1) })).status, 400, "already expired");
  assert.equal((await receive(ph, drug, { rate: 0 })).status, 400);
  assert.equal((await receive(ph, drug, { rate: 5, mrp: 3 })).status, 400, "rate above MRP");
  assert.equal((await receive(ph, drug, { quantity: 1.5 })).status, 400, "whole units only");
  const a = await receive(ph, drug); assert.equal(a.status, 201);
  const again = await receive(ph, drug, { quantity: 50, invoiceNo: "INV-2" }); assert.equal(again.body.quantity, 150); assert.equal(again.body.id, a.body.id);
  assert.equal((await receive(ph, drug, { expiry: month(20) })).status, 409, "same batch number, different expiry");
  assert.equal(admin.readAll(`hospitalData/${A}/hospital_stock_events`).length, 2);
});

test("an expiry month runs to its last day: stock dated this month is still usable, last month's is not", async () => {
  const { ph, drug } = await setup();
  assert.equal((await receive(ph, drug, { batchNo: "thismonth", expiry: month(0) })).status, 201);
  const pos = (await ph("GET", "/drugs")).body.drugs[0];
  assert.equal(pos.batches[0].state, "expiring"); assert.equal(pos.usable, 100);
});

test("dispense to an inpatient: first expiry first, the bill gets one line per batch, stock and charge move together", async () => {
  const { ph, drug, adm } = await setup();
  const late = (await receive(ph, drug, { batchNo: "LATE", expiry: month(24), rate: 3, mrp: 4, quantity: 10 })).body.id;
  const soon = (await receive(ph, drug, { batchNo: "SOON", expiry: month(6), rate: 2, quantity: 5 })).body.id;
  const r = await ph("POST", "/dispense", { drugId: drug, quantity: 8, admissionId: adm });
  assert.equal(r.status, 201); assert.match(r.body.number, /^PH\/\d{4}-\d{2}\/00001$/); assert.equal(r.body.billedToAdmission, true);
  assert.deepEqual([batch(soon).quantity, batch(late).quantity], [0, 7], "SOON first, then 3 from LATE");
  assert.equal(r.body.amountPaise, Math.round(5 * 200 * 1.12) + Math.round(3 * 300 * 1.12));
  const bill = (await x.api("GET", `/admissions/${adm}/bill`, null, "recep")).body;
  assert.deepEqual(bill.charges.filter(c => c.chargeType === "pharmacy").map(c => c.quantity).sort(), [3, 5]);
  assert.equal(bill.summary.gross, r.body.amountPaise);
  const logs = JSON.stringify(admin.readAll("auditLogs").map(l => l.data)); assert.ok(!logs.includes("Sita Devi") && !logs.includes("Paracetamol"), "no patient or drug names in audit");
});

test("never a half-filled or expired dispense: a shortfall is refused and changes nothing", async () => {
  const { ph, drug, adm } = await setup();
  const ok = (await receive(ph, drug, { batchNo: "OK", quantity: 5 })).body.id;
  admin.seed(`hospitalData/${A}/hospital_batches/${drug}_OLD`, { drugId: drug, drugName: "Paracetamol", batchNo: "OLD", expiryMonth: month(-2), quantity: 500, ratePaise: 100 });
  const r = await ph("POST", "/dispense", { drugId: drug, quantity: 6, admissionId: adm });
  assert.equal(r.status, 409); assert.match(r.body.error, /Only 5 unit\(s\)/);
  assert.equal(batch(ok).quantity, 5); assert.equal(batch(`${drug}_OLD`).quantity, 500);
  assert.equal(admin.readAll(`hospitalData/${A}/hospital_dispenses`).length, 0);
  assert.equal((await x.api("GET", `/admissions/${adm}/bill`, null, "recep")).body.charges.length, 0);
});

test("two counters selling the last units at the same moment: stock never goes negative", async () => {
  const { ph, drug, adm } = await setup();
  const id = (await receive(ph, drug, { quantity: 10 })).body.id;
  const results = await Promise.all([1, 2, 3].map(() => ph("POST", "/dispense", { drugId: drug, quantity: 4, admissionId: adm })));
  const won = results.filter(r => r.status === 201).length;
  assert.ok(won <= 2 && won >= 1, JSON.stringify(results.map(r => r.status)));
  assert.equal(batch(id).quantity, 10 - 4 * won); assert.ok(batch(id).quantity >= 0);
  assert.equal(admin.readAll(`hospitalData/${A}/hospital_dispenses`).length, won);
});

test("a discharged patient cannot be dispensed to; a controlled drug needs a prescription or a named orderer", async () => {
  const { ph, drug, ctrl, adm } = await setup();
  await receive(ph, drug); await receive(ph, ctrl, { batchNo: "C1" });
  assert.equal((await ph("POST", "/dispense", { drugId: ctrl, quantity: 1, admissionId: adm })).status, 400);
  assert.equal((await ph("POST", "/dispense", { drugId: ctrl, quantity: 1, admissionId: adm, orderNote: "Dr Rao, verbal order, entered by pharmacist" })).status, 201);
  assert.equal(admin.readAll("auditLogs").some(l => l.data.action === "medicine_dispensed" && l.data.details?.controlled === true), true);
  await x.api("POST", `/admissions/${adm}/discharge`, { dischargeType: "lama", note: "Left against advice" }, "recep");
  assert.equal((await ph("POST", "/dispense", { drugId: drug, quantity: 1, admissionId: adm })).status, 409);
});

test("against a prescription: the pharmacist sees the medicines and patient name, not the diagnosis; it cannot be used once cancelled", async () => {
  const { ph, drug } = await setup();
  await receive(ph, drug);
  const v = x.v1;
  await x.api("POST", `/visits/${v}/status`, { status: "in-consult" }, "recep");
  await x.api("POST", `/visits/${v}/consultation`, { complaints: "c", diagnosis: "SECRETDX" }, "doctor");
  const rxr = await x.api("POST", `/visits/${v}/prescriptions`, { items: [{ name: "Paracetamol 500 mg", dose: "1", frequency: "1-0-1", durationDays: 3, quantity: 6 }] }, "doctor"); const rx = rxr.body;
  const look = await ph("GET", `/prescription?number=${encodeURIComponent(rx.number)}`);
  assert.equal(look.status, 200); assert.equal(look.body.prescription.patientName, "Sita Devi"); assert.equal(look.body.prescription.items[0].name, "Paracetamol 500 mg");
  assert.ok(!JSON.stringify(look.body).includes("SECRETDX"), "no diagnosis for the pharmacy");
  assert.equal((await ph("GET", "/prescription?number=RX/0000-00/99999")).status, 404);
  const d = await ph("POST", "/dispense", { drugId: drug, quantity: 6, prescriptionId: rx.id });
  assert.equal(d.status, 201); assert.equal(d.body.billedToAdmission, false);
  assert.equal((await ph("GET", `/prescription?number=${encodeURIComponent(rx.number)}`)).body.dispensed[0].quantity, 6);
  await x.api("POST", `/prescriptions/${rx.id}/cancel`, { reason: "Wrong patient" }, "doctor");
  assert.equal((await ph("POST", "/dispense", { drugId: drug, quantity: 1, prescriptionId: rx.id })).status, 409);
  assert.equal((await ph("POST", "/dispense", { drugId: drug, quantity: 1, prescriptionId: rx.id, admissionId: "x" })).status, 400, "one or the other");
});

test("stock position flags expired, expiring and reorder; an adjustment needs a reason and is recorded", async () => {
  const { ph, drug } = await setup();
  const id = (await receive(ph, drug, { quantity: 15, expiry: month(1) })).body.id;
  admin.seed(`hospitalData/${A}/hospital_batches/${drug}_OLD`, { drugId: drug, drugName: "Paracetamol", batchNo: "OLD", expiryMonth: month(-3), quantity: 500, ratePaise: 100 });
  let p = (await ph("GET", "/drugs")).body.drugs[0];
  assert.deepEqual([p.usable, p.expired, p.expiring, p.reorder], [15, 500, 1, true], "500 expired tablets do not stop a reorder");
  assert.equal((await ph("POST", `/batches/${drug}_OLD/adjust`, { quantity: 0 })).status, 400);
  assert.equal((await ph("POST", `/batches/${drug}_OLD/adjust`, { quantity: 0, reason: "Expired, written off" })).status, 200);
  assert.equal((await ph("POST", `/batches/${id}/adjust`, { quantity: -1, reason: "typo" })).status, 400);
  p = (await ph("GET", "/drugs")).body.drugs[0]; assert.equal(p.expired, 0);
  const ev = admin.readAll(`hospitalData/${A}/hospital_stock_events`).map(e => e.data).find(e => e.kind === "adjust");
  assert.deepEqual([ev.change, ev.after, ev.reason], [-500, 0, "Expired, written off"]);
  assert.equal((await ph("GET", "/dispenses")).status, 200);
});
