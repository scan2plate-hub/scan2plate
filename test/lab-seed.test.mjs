// Checks the staging seed script against the real backend, using the in-memory Firebase stub. No real project is touched.
import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(11500, 100);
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
const call = (method, path, token, body) => fetch(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const { runSeed, assertSafeTarget, labPlans, emailFor, STAFF } = await import("../scripts/lib/lab-seed-core.mjs");
const db = (await import("firebase-admin/firestore")).getFirestore();
const auth = { users: new Map(),
  async getUserByEmail(email) { const u = this.users.get(email); if (!u) throw Object.assign(new Error("none"), { code: "auth/user-not-found" }); return u; },
  async createUser({ email, password }) { const u = { uid: `uid-${this.users.size + 1}`, email, password }; this.users.set(email, u); return u; } };
let n = 0; const makePassword = () => `pw-${++n}-${"x".repeat(14)}`;
const tokenOf = (email) => { const u = auth.users.get(email); admin.authUsers.set(`tok-${u.uid}`, { uid: u.uid, email }); return `tok-${u.uid}`; };

test("the seed refuses production and unconfirmed runs", () => {
  assert.throws(() => assertSafeTarget({ project: "scan2serve-23bf6", confirm: true }), /production/);
  assert.throws(() => assertSafeTarget({ project: "my-staging", confirm: false }), /confirm-staging/);
  assert.throws(() => assertSafeTarget({ project: "", confirm: true }), /--project/);
  assert.doesNotThrow(() => assertSafeTarget({ project: "my-staging", confirm: true }));
});

test("the seed creates three fictional labs; passwords are generated, not stored; reruns change nothing", async () => {
  admin.resetStore();
  const first = await runSeed({ db, auth, makePassword });
  assert.equal(first.created.length, 3); assert.equal(first.skipped.length, 0);
  assert.equal(auth.users.size, 15);
  const all = JSON.stringify(admin.readAll("restaurants").concat(admin.readAll("memberships")));
  for (const u of auth.users.values()) assert.ok(!all.includes(u.password), "no password is written to the database");
  assert.equal(new Set([...auth.users.values()].map(u => u.password)).size, 15, "every password is different");
  for (const { lab } of first.created) { const b = admin.store.get(`restaurants/${lab.id}`); assert.equal(b.staging, true); assert.equal(b.businessType, "laboratory"); }
  const before = JSON.stringify(admin.readAll("memberships"));
  const second = await runSeed({ db, auth, makePassword });
  assert.equal(second.created.length, 0); assert.equal(second.skipped.length, 3); assert.equal(JSON.stringify(admin.readAll("memberships")), before); assert.equal(auth.users.size, 15);
  // an existing person is never given a new password
  admin.store.delete("restaurants/STG_LAB_BRAVO"); const third = await runSeed({ db, auth, makePassword });
  assert.equal(third.created.length, 1); assert.ok(third.created[0].members.every(m => m.password === ""));
});

test("every seeded sign-in reaches the right laboratory screen and permissions through the real backend", async () => {
  admin.resetStore(); auth.users.clear(); await runSeed({ db, auth, makePassword });
  const [alpha, bravo, charlie] = labPlans();
  const seeCan = async (lab, key) => (await call("GET", "/api/platform/me/businesses", tokenOf(emailFor(lab, STAFF.find(s => s.key === key))))).body.businesses.find(b => b.id === lab.id);
  assert.equal((await seeCan(alpha, "pathologist")).labRole, "pathologist");
  assert.equal((await seeCan(alpha, "owner")).role, "owner");
  const api = (lab, key, path, method = "GET", body) => call(method, `/api/lab/${lab.id}${path}`, tokenOf(emailFor(lab, STAFF.find(s => s.key === key))), body);
  assert.equal((await api(alpha, "frontdesk", "/patients?q=ab")).status, 200);
  assert.equal((await api(alpha, "frontdesk", "/dashboard")).status, 200);
  assert.equal((await api(alpha, "tech", "/subscription")).body.subscription.state, "active");
  assert.equal((await api(bravo, "owner", "/subscription")).body.subscription.state, "grace");
  assert.equal((await api(bravo, "frontdesk", "/patients?q=ab")).status, 200, "grace: still working");
  const c = await api(charlie, "owner", "/subscription"); assert.equal(c.body.subscription.state, "awaiting_payment"); assert.equal(c.body.canRenew, true);
  assert.equal((await api(charlie, "frontdesk", "/patients?q=ab")).status, 402, "never paid: locked");
  assert.equal((await api(alpha, "owner", "/patients?q=ab")).status, 200);
  // labs cannot see each other
  assert.equal((await call("GET", `/api/lab/${alpha.id}/patients?q=ab`, tokenOf(emailFor(bravo, STAFF[0])))).status, 404);
});
