import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";


process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(7750, 520);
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

const SUPER = "t-super";
const sa = (method, path, body) => call(method, `/api/superadmin${path}`, body, SUPER);
async function makeDemo(tag = "") {
  if (!tag) { admin.resetStore(); admin.knownAuthEmails.clear(); }
  admin.authUsers.set(SUPER, { uid: "u-super", email: "boss@scan2plate.com" }); admin.seed("superAdmins/u-super", { role: "super_admin", status: "active" });
  // Hospital is not launched: a demo needs staging switched on for it, exactly as the Super Admin console does.
  if (!tag) assert.equal((await sa("POST", "/demo", { productId: "hospital" })).status, 409, "an unlaunched category needs staging on");
  assert.equal((await sa("POST", "/products/hospital/staging", { enabled: true })).status, 200);
  const made = await sa("POST", "/demo", { productId: "hospital" });
  assert.equal(made.status, 201);
  const who = {};
  for (const a of made.body.accounts) { const token = `t-${tag}${a.role}`; admin.authUsers.set(token, { uid: `uid-${a.email}`, email: a.email }); who[a.role.split(" ")[0].toLowerCase()] = token; }
  return { id: made.body.business.id, who, made: made.body };
}
const as = (id, token) => (method, path, body) => call(method, `/api/hospital/${id}${path}`, body, token);

test("a demo hospital: one sign-in per hospital role, a queue and a finished consultation to look at, nothing real", async () => {
  const { id, who, made } = await makeDemo();
  assert.deepEqual(Object.keys(who).sort(), ["accountant", "doctor", "hospital", "laboratory", "nurse", "owner", "pharmacist", "receptionist"]);
  const biz = admin.store.get(`restaurants/${id}`);
  assert.deepEqual([biz.demo, biz.businessType, biz.billingState], [true, "hospital", "trial"]);
  assert.ok(made.accounts.every(a => a.email.endsWith("@example.com")), "demo sign-ins use the reserved domain");
  const patients = admin.readAll(`hospitalData/${id}/hospital_patients`).map(r => r.data);
  assert.equal(patients.length, 6);
  assert.ok(patients.every(p => p.demo && /^Demo Patient/.test(p.name) && /^0{9}\d$/.test(p.phone)), "made-up names, and phone numbers that cannot be real");
  const recep = as(id, who.receptionist);
  const q = await recep("GET", "/visits");
  assert.equal(q.status, 200); assert.equal(q.body.visits.length, 4);
  assert.deepEqual(q.body.visits.map(v => v.status).sort(), ["done", "in-consult", "waiting", "waiting"]);
  const found = await recep("GET", "/patients?q=Demo Patient");
  assert.equal(found.body.patients.length, 6);
  // the seeded data is read by the real routes: the doctor reads their own finished consultation
  const doctorOrder = async () => (as(id, who.doctor)("POST", `/admissions/${inpatients[0].id}/investigations`, { tariffId: (await as(id, who.doctor)("GET", "/investigations/catalogue")).body.tests.find(t => t.department === "lab").id }));
  const doctor = as(id, who.doctor), done = q.body.visits.find(v => v.status === "done");
  const clin = await doctor("GET", `/visits/${done.id}/clinical`);
  assert.equal(clin.status, 200); assert.match(clin.body.consultation.diagnosis, /fictional/); assert.match(clin.body.prescriptions[0].number, /^RX\/\d{4}-\d{2}\/00001$/);
  // ...and is linked to Dr Demo Physician only, not the paediatrician
  const paed = q.body.visits.find(v => v.doctorName === "Demo Paediatrician");
  assert.equal((await doctor("GET", `/visits/${paed.id}/clinical`)).status, 403);
  // the bed board and inpatient list have something in them, and admissions continue the seeded numbering
  const board = (await recep("GET", "/beds/board")).body;
  assert.deepEqual([board.wards.length, board.totals.total, board.totals.occupied], [2, 6, 1]);
  const inpatients = (await recep("GET", "/admissions")).body.admissions;
  assert.equal(inpatients.length, 1); assert.equal(inpatients[0].patientName, "Demo Patient Five");
  const free = board.wards.find(w => w.ward.gender === "any").beds.find(b => b.status === "available");
  const next = await recep("POST", "/admissions", { patientId: found.body.patients.find(p => p.name === "Demo Patient One").id, bedId: free.id, doctorId: q.body.visits[0].doctorId });
  assert.equal(next.status, 201); assert.ok(next.body.admissionNo.endsWith("00002"));
  // the inpatient's bill has real figures, and receipt numbering continues after the seeded deposit
  const ip = inpatients[0], b = (await recep("GET", `/admissions/${ip.id}/bill`)).body;
  assert.deepEqual([b.summary.gross, b.summary.received, b.summary.balance], [100000, 200000, 0]); assert.equal(b.summary.refundDue, 100000);
  assert.equal((await recep("GET", "/tariffs")).body.tariffs.length, 6);
  const dep = await recep("POST", `/admissions/${ip.id}/payments`, { kind: "deposit", amount: 500, mode: "cash" });
  assert.ok(dep.body.receiptNo.endsWith("00002"));
  // the pharmacy has stock to look at: a pharmacist sees a reorder flag and an expired batch, and can dispense to the inpatient
  const pharm = as(id, who.pharmacist), stock = (await pharm("GET", "/pharmacy/drugs")).body.drugs;
  assert.equal(stock.length, 3); assert.deepEqual(stock.map(d => [d.reorder, d.expired > 0]).sort(), [[false, false], [true, false], [true, true]]);
  const tabletA = stock.find(d => d.drug.name.startsWith("Demo Tablet A")).drug.id;
  assert.equal((await pharm("POST", "/pharmacy/dispense", { drugId: tabletA, quantity: 10, admissionId: inpatients[0].id })).status, 201);
  assert.equal((await pharm("GET", `/pharmacy/drugs`)).body.drugs.find(d => d.drug.id === tabletA).usable, 450);
  assert.equal((await recep("GET", "/pharmacy/drugs")).status, 403);
  // nursing chart, emergency board and a theatre booking exist, and the roles see what they should
  const nurse = as(id, who.nurse), anyAdm = inpatients[0].id;
  assert.equal((await nurse("GET", `/admissions/${anyAdm}/observations`)).body.observations.length, 1);
  assert.deepEqual((await as(id, who.receptionist)("GET", "/emergency")).body.cases.map(c => c.triage), [2, 0]);
  const tomorrow = new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10);
  assert.equal((await as(id, who.doctor)("GET", `/ot?day=${tomorrow}`)).body.bookings.length, 1);
  // staff records and attendance exist for the manager; the accountant can run a report
  assert.equal((await as(id, who.hospital)("GET", "/staff")).body.staff.length, 3);
  assert.equal((await as(id, who.hospital)("GET", `/attendance?day=${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}`)).body.marks.length, 3);
  const td = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10), rep = await as(id, who.accountant)("GET", `/reports/summary?from=${td}&to=${td}`);
  assert.equal(rep.status, 200); assert.ok(rep.body.totals.opdVisits >= 1 && rep.body.totals.admissions >= 1);
  const setupState = (await as(id, who.hospital)("GET", "/setup")).body;
  assert.equal(setupState.ready, true, "a demo hospital arrives set up"); assert.match(setupState.profile.registrationNumber, /fictional/);
  // the laboratory technician has a waiting order and an imaging report to look at, and can enter the result
  const lab = as(id, who.laboratory), waiting = (await lab("GET", "/investigations?status=ordered")).body.investigations;
  assert.equal(waiting.length, 1); assert.equal(waiting[0].department, "lab");
  assert.equal((await lab("GET", "/investigations?status=reported")).body.investigations[0].department, "radiology");
  assert.equal((await lab("POST", `/investigations/${waiting[0].id}/result`, { rows: [{ parameter: "Demo value", value: "1" }] })).status, 200);
  assert.equal((await doctorOrder()).status, 201, "a new order continues the numbering");
  // the doctor can carry on with the patient who is in the room
  const inRoom = q.body.visits.find(v => v.status === "in-consult");
  assert.equal((await doctor("POST", `/visits/${inRoom.id}/consultation`, { complaints: "Typed during the demo" })).status, 200);
  assert.equal((await doctor("POST", `/visits/${inRoom.id}/prescriptions`, { items: [{ name: "Demo tablet (fictional)" }] })).body.number.endsWith("00002"), true, "numbering continues after the seeded prescription");
});

test("each demo role sees what its role allows, and a demo hospital is isolated from another hospital", async () => {
  const { id, who } = await makeDemo();
  const visit = (await as(id, who.receptionist)("GET", "/visits")).body.visits[0];
  const expect = { receptionist: [200, 403], hospital: [200, 403], nurse: [200, 200], doctor: [200, 200], accountant: [200, 403], pharmacist: [200, 403], owner: [200, 200] };
  for (const [role, [queue, clinical]] of Object.entries(expect)) {
    const api = as(id, who[role]);
    assert.equal((await api("GET", "/visits")).status, queue, `${role} queue`);
    const c = (await api("GET", `/visits/${visit.id}/clinical`)).status;
    assert.ok(c === clinical || (role === "doctor" && c === 403), `${role} clinical ${c}`);   // a doctor reads only their own doctor's patients
  }
  assert.equal((await as(id, who.receptionist)("POST", "/doctors", { name: "X", fee: 1 })).status, 403);
  assert.equal((await as(id, who.hospital)("GET", "/bills")).status, 200);
  const other = await makeDemo("b-");                                  // a second demo hospital
  assert.equal((await as(other.id, who.receptionist)("GET", "/visits")).status, 404, "a login of one demo hospital opens nothing in another");
});
