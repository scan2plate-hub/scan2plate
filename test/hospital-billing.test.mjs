import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { HOSPITAL_BASE_ROLE } from "../public/js/rbac.js";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 600);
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
const day = n => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
async function setup({ rate = 1000, nursing = 0 } = {}) {
  await reset();
  const w = (await x.api("POST", "/wards", { name: "General", bedChargePerDay: rate, nursingChargePerDay: nursing }, "mgr")).body.id;
  const b1 = (await x.api("POST", "/beds", { wardId: w, bedNo: "G-1" }, "mgr")).body.id;
  const b2 = (await x.api("POST", "/beds", { wardId: w, bedNo: "G-2" }, "mgr")).body.id;
  const adm = (await x.api("POST", "/admissions", { patientId: x.pid, bedId: b1, doctorId: x.rao }, "recep")).body.id;
  return { w, b1, b2, adm };
}
const bill = (adm, who = "recep") => x.api("GET", `/admissions/${adm}/bill`, null, who);
const pay = (adm, body, who = "recep") => x.api("POST", `/admissions/${adm}/payments`, { mode: "cash", ...body }, who);
const stored = col => admin.readAll(`hospitalData/${A}/${col}`).map(r => ({ id: r.id, ...r.data }));

test("the first day's bed charge is posted on admission and never twice, even when two people ask at once", async () => {
  const { adm } = await setup({ rate: 1500, nursing: 200 });
  let b = (await bill(adm)).body;
  assert.deepEqual(b.charges.map(c => [c.chargeType, c.amountPaise]).sort(), [["bed", 150000], ["nursing", 20000]]);
  await Promise.all([1, 2, 3].map(() => x.api("POST", `/admissions/${adm}/bed-charges`, {}, "recep")));
  b = (await bill(adm)).body; assert.equal(b.charges.length, 2, "still one bed line and one nursing line for today");
  // backdate the admission by two days: the missing days are filled in, today is not repeated
  admin.store.set(`hospitalData/${A}/hospital_admissions/${adm}`, { ...admin.store.get(`hospitalData/${A}/hospital_admissions/${adm}`), admittedDay: day(-2) });
  const posted = (await x.api("POST", `/admissions/${adm}/bed-charges`, {}, "recep")).body.posted;
  assert.equal(posted, 4); b = (await bill(adm)).body; assert.equal(b.summary.gross, 3 * 170000); assert.equal(b.charges.length, 6);
  assert.equal((await x.api("POST", `/admissions/${adm}/bed-charges`, {}, "recep")).body.posted, 0);
});

test("a tariff is priced by room class; a reception user may charge only from the list, a manager may price by hand", async () => {
  const { adm } = await setup({ rate: 0 });
  assert.equal((await x.api("POST", "/tariffs", { name: "Dressing", rate: 100 }, "recep")).status, 403);
  assert.equal((await x.api("POST", "/tariffs", { name: "Dressing", rate: -1 }, "mgr")).status, 400);
  const t = (await x.api("POST", "/tariffs", { code: "dr1", name: "Dressing", chargeType: "procedure", rate: 100, rateByClass: { private: 250, icu: 0 }, gstPercent: 5 }, "mgr")).body.id;
  assert.equal((await x.api("POST", "/tariffs", { code: "DR1", name: "Other", rate: 1 }, "mgr")).status, 409, "codes are unique");
  assert.equal((await x.api("GET", "/tariffs", null, "nurse")).status, 403, "price list is for billing roles");
  const c = await x.api("POST", `/admissions/${adm}/charges`, { tariffId: t, quantity: 2 }, "recep");
  assert.equal(c.status, 201); assert.equal(c.body.amountPaise, 2 * 10000 * 105 / 100, "general class: base rate, 5% on top");
  assert.equal((await x.api("POST", `/admissions/${adm}/charges`, { name: "Free-for-all", rate: 5, reason: "x" }, "recep")).status, 403, "no hand-priced charges for reception");
  assert.equal((await x.api("POST", `/admissions/${adm}/charges`, { name: "Special nursing", rate: 500, chargeType: "nursing" }, "mgr")).status, 400, "a reason is needed");
  assert.equal((await x.api("POST", `/admissions/${adm}/charges`, { name: "Special nursing", rate: 500, chargeType: "nursing", reason: "Not on the list" }, "mgr")).status, 201);
  assert.equal((await x.api("POST", `/admissions/${adm}/charges`, { tariffId: "nope" }, "recep")).status, 400);
  assert.equal((await x.api("POST", `/admissions/${adm}/charges`, { tariffId: t, quantity: 0 }, "recep")).status, 400);
  assert.equal((await bill(adm)).body.summary.gross, 21000 + 50000);
});

test("a discount needs a manager and a reason; it is applied before tax", async () => {
  const { adm } = await setup({ rate: 0 });
  const t = (await x.api("POST", "/tariffs", { name: "Scan", rate: 1000, gstPercent: 18 }, "mgr")).body.id;
  assert.equal((await x.api("POST", `/admissions/${adm}/charges`, { tariffId: t, discount: 100, reason: "Staff" }, "recep")).status, 403);
  assert.equal((await x.api("POST", `/admissions/${adm}/charges`, { tariffId: t, discount: 100 }, "mgr")).status, 400);
  const c = await x.api("POST", `/admissions/${adm}/charges`, { tariffId: t, discount: 100, reason: "Hardship" }, "mgr");
  assert.equal(c.body.amountPaise, Math.round(90000 * 1.18));
  assert.equal((await x.api("POST", `/admissions/${adm}/charges`, { tariffId: t, discount: 5000, reason: "All of it" }, "mgr")).status, 400, "a free line is refused");
});

test("a wrong charge is reversed, not deleted: the pair stays on the bill and nets to zero", async () => {
  const { adm } = await setup({ rate: 0 });
  const t = (await x.api("POST", "/tariffs", { name: "Scan", rate: 1000 }, "mgr")).body.id;
  const id = (await x.api("POST", `/admissions/${adm}/charges`, { tariffId: t }, "recep")).body.id;
  assert.equal((await x.api("POST", `/charges/${id}/reverse`, { reason: "Posted to the wrong patient" }, "recep")).status, 403, "reversal needs the void permission");
  assert.equal((await x.api("POST", `/charges/${id}/reverse`, { reason: "" }, "mgr")).status, 400);
  const r = await x.api("POST", `/charges/${id}/reverse`, { reason: "Posted to the wrong patient" }, "mgr");
  assert.equal(r.status, 200);
  assert.equal((await x.api("POST", `/charges/${id}/reverse`, { reason: "again" }, "mgr")).status, 409);
  assert.equal((await x.api("POST", `/charges/${r.body.id}/reverse`, { reason: "undo undo" }, "mgr")).status, 409, "a reversal cannot be reversed");
  const b = (await bill(adm)).body; assert.equal(b.charges.length, 2); assert.equal(b.summary.gross, 0);
  assert.equal(b.charges.find(c => c.id === id).isReversed, true);
});

test("deposits, partial payments, refunds: numbered receipts, balance never negative, refund capped at what was received", async () => {
  const { adm } = await setup({ rate: 0 });
  const t = (await x.api("POST", "/tariffs", { name: "Surgery", chargeType: "ot", rate: 20000 }, "mgr")).body.id;
  await x.api("POST", `/admissions/${adm}/charges`, { tariffId: t }, "recep");
  assert.equal((await pay(adm, { kind: "deposit", amount: 0 })).status, 400);
  assert.equal((await pay(adm, { kind: "deposit", amount: 5000, mode: "upi" })).status, 400, "UPI needs a reference");
  const d = await pay(adm, { kind: "deposit", amount: 5000 }); assert.equal(d.status, 201); assert.match(d.body.receiptNo, /^IPR\/\d{4}-\d{2}\/00001$/);
  const p = await pay(adm, { kind: "payment", amount: 10000, mode: "card", reference: "TXN123" }); assert.ok(p.body.receiptNo.endsWith("00002"));
  let b = (await bill(adm)).body; assert.deepEqual([b.summary.gross, b.summary.received, b.summary.balance, b.summary.refundDue], [2000000, 1500000, 500000, 0]);
  assert.equal((await pay(adm, { kind: "refund", amount: 100, note: "x" }, "recep")).status, 403, "only a manager refunds");
  assert.equal((await pay(adm, { kind: "refund", amount: 100 }, "mgr")).status, 400, "a refund needs a reason");
  assert.equal((await pay(adm, { kind: "refund", amount: 99999, note: "Too much" }, "mgr")).status, 409, "cannot refund more than was received");
  assert.equal((await pay(adm, { kind: "payment", amount: 7000 })).status, 201);
  b = (await bill(adm)).body; assert.deepEqual([b.summary.balance, b.summary.refundDue], [0, 200000], "overpaid: a refund is due, not a negative balance");
  assert.equal((await pay(adm, { kind: "refund", amount: 2000, note: "Overpayment returned" }, "mgr")).status, 201);
  b = (await bill(adm)).body; assert.deepEqual([b.summary.balance, b.summary.refundDue, b.summary.received], [0, 0, 2000000]);
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_admissions/${adm}`).receivedPaise, 2000000, "the running total agrees with the receipts");
});

test("simultaneous payments all get distinct receipt numbers and the total is exact", async () => {
  const { adm } = await setup({ rate: 0 });
  const r = await Promise.all(Array.from({ length: 6 }, () => pay(adm, { kind: "deposit", amount: 100 })));
  assert.ok(r.every(z => z.status === 201)); assert.equal(new Set(r.map(z => z.body.receiptNo)).size, 6);
  assert.equal((await bill(adm)).body.summary.received, 60000);
});

test("discharge waits for the bill: blocked while money is owed, a manager can override with a note, other exits are never blocked", async () => {
  const { adm, b1 } = await setup({ rate: 1000 });
  const out = await x.api("POST", `/admissions/${adm}/discharge`, { dischargeType: "discharged" }, "recep");
  assert.equal(out.status, 409); assert.match(out.body.error, /₹1000\.00 outstanding/);
  assert.equal((await x.api("POST", `/admissions/${adm}/discharge`, { dischargeType: "discharged", allowOutstanding: true, note: "Family will pay tomorrow" }, "recep")).status, 409, "reception cannot override");
  assert.equal((await x.api("POST", `/admissions/${adm}/discharge`, { dischargeType: "discharged", allowOutstanding: true }, "mgr")).status, 409, "a note is needed");
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_beds/${b1}`).status, "occupied", "a refused discharge changes nothing");
  await pay(adm, { kind: "payment", amount: 1000 });
  assert.equal((await x.api("POST", `/admissions/${adm}/discharge`, { dischargeType: "discharged" }, "recep")).status, 200);
  const list = (await x.api("GET", "/admissions?status=discharged", null, "recep")).body.admissions; assert.equal(list.length, 1);
  assert.equal((await pay(adm, { kind: "payment", amount: 1 })).status, 201, "receipts can still be taken after discharge");
  assert.equal((await x.api("POST", `/admissions/${adm}/charges`, { name: "Late", rate: 1, reason: "late entry" }, "mgr")).status, 409, "no new charges after discharge");
});

test("an override leaves the balance open, and a referral or LAMA exit is not blocked by one", async () => {
  const { adm, b1, b2 } = await setup({ rate: 1000 });
  const id2 = (await x.api("POST", "/admissions", { patientId: x.pid2, bedId: b2, doctorId: x.rao }, "recep")).body.id;
  assert.equal((await x.api("POST", `/admissions/${adm}/discharge`, { dischargeType: "discharged", allowOutstanding: true, note: "Family will pay tomorrow" }, "mgr")).status, 200);
  assert.equal((await bill(adm)).body.summary.balance, 100000);
  assert.equal((await x.api("POST", `/admissions/${id2}/discharge`, { dischargeType: "lama", note: "Left against advice, informed" }, "recep")).status, 200);
  assert.equal(admin.store.get(`hospitalData/${A}/hospital_beds/${b1}`).status, "cleaning");
});

test("transfer bills the days so far at the bed being left, and nothing leaks into audit logs", async () => {
  const { adm } = await setup({ rate: 1000 });
  const icu = (await x.api("POST", "/wards", { name: "ICU", bedChargePerDay: 5000 }, "mgr")).body.id;
  const ib = (await x.api("POST", "/beds", { wardId: icu, bedNo: "I-1" }, "mgr")).body.id;
  assert.equal((await x.api("POST", `/admissions/${adm}/transfer`, { toBedId: ib, reason: "Needs ICU" }, "nurse")).status, 200);
  await x.api("POST", `/admissions/${adm}/bed-charges`, {}, "recep");
  const lines = (await bill(adm)).body.charges; assert.deepEqual(lines.map(c => c.amountPaise), [100000], "today is billed once, at the bed being left; the ICU rate starts tomorrow");
  const logs = JSON.stringify(admin.readAll("auditLogs").map(l => l.data));
  assert.ok(!logs.includes("Sita Devi") && !logs.includes("Needs ICU"));
});

test("billing is closed to other roles and other hospitals, and the browser cannot read it", async () => {
  const { adm } = await setup({ rate: 0 });
  for (const who of ["nurse", "doctor"]) assert.equal((await bill(adm, who)).status, 403, `${who} does not see the bill`);
  assert.equal((await pay(adm, { kind: "deposit", amount: 1 }, "nurse")).status, 403);
  assert.equal((await call("GET", `/api/hospital/${B}/admissions/${adm}/bill`, null, USERS.doctor)).status, 404);
  assert.equal((await call("GET", `/api/hospital/${A}/admissions/${adm}/bill`, null, USERS.bdoc)).status, 404);
  assert.ok(![...admin.store.keys()].some(k => /^restaurants\/[^/]+\/hospital_(charges|payments|tariffs)/.test(k)));
});
