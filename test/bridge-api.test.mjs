import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(8300, 250);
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
}).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));

const B = "RST_BRDG_AAAA", B2 = "RST_OTHER_BBBB";
const OWNER = "t-owner", CASHIER = "t-cashier", WAITER = "t-waiter", OTHER = "t-other";
const staff = (path, body, t = OWNER, b = B) => call("POST", `/api/bridge/${b}${path}`, body, t);
const agent = (path, body, token) => call("POST", `/api/bridge/agent${path}`, body, token);
const get = path => admin.store.get(path);

function reset(over = {}) {
  admin.resetStore();
  for (const [t, uid] of [[OWNER, "u-owner"], [CASHIER, "u-cashier"], [WAITER, "u-waiter"], [OTHER, "u-other"]]) admin.authUsers.set(t, { uid, email: `${uid}@example.com` });
  const base = { businessType: "restaurant", subscriptionStatus: "active", planExpiryDate: new Date(Date.now() + 9e9) };
  admin.seed(`restaurants/${B}`, { ...base, restaurantName: "Cafe One", adminUid: "u-owner", ...over });
  admin.seed(`restaurants/${B2}`, { ...base, restaurantName: "Other Biz", adminUid: "u-other" });
  admin.seed("memberships/u-cashier_" + B, { uid: "u-cashier", businessId: B, role: "cashier", status: "active" });
  admin.seed("memberships/u-waiter_" + B, { uid: "u-waiter", businessId: B, role: "waiter", status: "active" });
}
async function pairDevice(name = "Counter PC", business = B, token = OWNER) {
  const code = (await staff("/pairing", {}, token, business)).body.code;
  const r = await agent("/pair", { code, name });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { ...r.body, code };
}
const heartbeat = (d, printers = [{ id: "counter", name: "Counter", type: "tcp" }]) => agent("/heartbeat", { version: "0.1.0", printers }, d.deviceToken);

test("staff routes need sign-in, a role and an active subscription", async () => {
  reset();
  for (const p of ["/pairing", "/jobs", "/devices/x/revoke"]) assert.equal((await staff(p, {}, "")).status, 401, p);
  assert.equal((await staff("/pairing", {}, OTHER)).status, 404, "stranger");
  assert.equal((await staff("/pairing", {}, WAITER)).status, 403);
  assert.equal((await staff("/pairing", {}, CASHIER)).status, 403, "cashier prints but cannot pair");
  assert.equal((await staff("/pairing", {}, OWNER)).status, 201);
  reset({ subscriptionStatus: "expired" });
  assert.equal((await staff("/pairing", {})).status, 402);
});

test("pairing: a code works once, stores only hashes, and the device token is shown once", async () => {
  reset();
  const code = (await staff("/pairing", {})).body.code;
  assert.match(code, /^[A-HJKMNP-Z2-9]{8}$/);
  assert.equal(admin.readAll("bridgePairings").length, 1);
  assert.equal(JSON.stringify(admin.readAll("bridgePairings")).includes(code), false, "the code itself is not stored");
  const r = await agent("/pair", { code: code.toLowerCase(), name: "Counter PC" });
  assert.equal(r.status, 201); assert.equal(r.body.businessId, B);
  const [id, secret] = r.body.deviceToken.split(".");
  assert.equal(id, r.body.deviceId); assert.equal(secret.length, 64);
  assert.equal(JSON.stringify(admin.readAll("bridgeSecrets")).includes(secret), false, "only a hash of the secret is stored");
  assert.equal(JSON.stringify(admin.readAll(`restaurants/${B}/bridge_devices`)).includes(secret), false);
  assert.equal((await agent("/pair", { code, name: "Second" })).status, 400, "used");
  assert.equal((await agent("/pair", { code: "ZZZZZZZZ", name: "x" })).status, 400);
  assert.equal((await agent("/pair", { code: "short", name: "x" })).status, 400);
  assert.equal(admin.readAll(`restaurants/${B}/bridge_devices`).length, 1);
});

test("an expired pairing code is refused", async () => {
  reset();
  const code = (await staff("/pairing", {})).body.code;
  const entry = admin.readAll("bridgePairings")[0];
  admin.store.get(`bridgePairings/${entry.id}`).expiresAtMs = Date.now() - 1000;
  assert.equal((await agent("/pair", { code, name: "Late" })).status, 400);
});

test("agent routes refuse missing, malformed, wrong and revoked tokens", async () => {
  reset();
  const d = await pairDevice();
  for (const p of ["/heartbeat", "/jobs/claim", "/jobs/x/result"]) {
    assert.equal((await agent(p, {})).status, 401, `${p} no token`);
    assert.equal((await agent(p, {}, "nodot")).status, 401);
    assert.equal((await agent(p, {}, `${d.deviceId}.${"0".repeat(64)}`)).status, 401, `${p} wrong secret`);
    assert.equal((await agent(p, {}, `../x.${"0".repeat(64)}`)).status, 401);
  }
  assert.equal((await heartbeat(d)).status, 200);
  assert.equal((await staff(`/devices/${d.deviceId}/revoke`, {})).status, 200);
  assert.equal((await heartbeat(d)).status, 401, "revoked token stops working at once");
  assert.equal((await staff(`/devices/${d.deviceId}/revoke`, {})).status, 409);
  assert.equal(get(`restaurants/${B}/bridge_devices/${d.deviceId}`).revoked, true);
  assert.equal((await staff("/devices/ghost/revoke", {})).status, 404);
  assert.equal((await staff(`/devices/${d.deviceId}/revoke`, {}, CASHIER)).status, 403);
});

test("a suspended or expired business's device is refused with 402", async () => {
  reset();
  const d = await pairDevice();
  admin.store.get(`restaurants/${B}`).status = "suspended";
  assert.equal((await heartbeat(d)).status, 402);
});

test("heartbeat records the printers and last-seen time; junk printers are dropped", async () => {
  reset();
  const d = await pairDevice();
  await heartbeat(d, [{ id: "counter", name: "Counter", type: "tcp", host: "10.0.0.5", secret: "x" }, { id: "", type: "tcp" }, { id: "kitchen", type: "bogus" }]);
  const dev = get(`restaurants/${B}/bridge_devices/${d.deviceId}`);
  assert.deepEqual(dev.printers, [{ id: "counter", name: "Counter", type: "tcp" }, { id: "kitchen", name: "kitchen", type: "tcp" }]);
  assert.ok(Date.now() - dev.lastSeenMs < 5000); assert.equal(dev.version, "0.1.0");
  assert.equal(JSON.stringify(dev).includes("10.0.0.5"), false, "network addresses are not uploaded");
});

test("queueing a job: needs bridge.print, a live device, a reported printer, and clean lines", async () => {
  reset();
  const d = await pairDevice(); await heartbeat(d);
  const job = (body, t = CASHIER) => staff("/jobs", { deviceId: d.deviceId, printerId: "counter", ...body }, t);
  assert.equal((await job({ kind: "test" }, WAITER)).status, 403);
  assert.equal((await job({ kind: "test" }, OTHER)).status, 404);
  assert.equal((await job({ kind: "banana" })).status, 400);
  assert.equal((await job({ kind: "test", printerId: "ghost" })).status, 400);
  assert.equal((await job({ kind: "test", deviceId: "ghost" })).status, 400);
  assert.equal((await job({ kind: "receipt", lines: [] })).status, 400);
  const ok = await job({ kind: "receipt", lines: [{ t: "<b>Total</b>", r: "Rs. 5", raw: [27, 64] }], paper: 58 });
  assert.equal(ok.status, 201);
  const stored = get(`restaurants/${B}/bridge_jobs/${ok.body.id}`);
  assert.equal(stored.status, "queued"); assert.equal(stored.paper, 58); assert.doesNotMatch(JSON.stringify(stored.lines), /[<>]|raw/);
  const t = await job({ kind: "test" });
  assert.ok(get(`restaurants/${B}/bridge_jobs/${t.body.id}`).lines.length > 5, "the server builds the test slip");
  await staff(`/devices/${d.deviceId}/revoke`, {});
  assert.equal((await job({ kind: "test" })).status, 400, "revoked device");
});

test("a business cannot queue to, or see jobs of, another business's device", async () => {
  reset();
  const other = await pairDevice("Their PC", B2, OTHER); await heartbeat(other);
  assert.equal((await staff("/jobs", { kind: "test", deviceId: other.deviceId, printerId: "counter" }, OWNER, B)).status, 400, "not found in this business");
  const mine = await pairDevice(); await heartbeat(mine);
  await staff("/jobs", { kind: "test", deviceId: mine.deviceId, printerId: "counter" });
  assert.deepEqual((await agent("/jobs/claim", {}, other.deviceToken)).body.jobs, [], "the other computer sees nothing");
  assert.equal((await agent("/jobs/claim", {}, mine.deviceToken)).body.jobs.length, 1);
});

test("claim hands each job out once, oldest first, at most 5 at a time; result closes it", async () => {
  reset();
  const d = await pairDevice(); await heartbeat(d);
  const ids = [];
  for (let i = 0; i < 7; i++) { ids.push((await staff("/jobs", { kind: "receipt", deviceId: d.deviceId, printerId: "counter", lines: [{ t: `Job ${i}` }] })).body.id); admin.store.get(`restaurants/${B}/bridge_jobs/${ids[i]}`).queuedAtMs = Date.now() - (100 - i) * 1000; }
  const first = (await agent("/jobs/claim", {}, d.deviceToken)).body.jobs;
  assert.deepEqual(first.map(j => j.id), ids.slice(0, 5)); assert.equal(first[0].lines[0].t, "Job 0");
  const second = (await agent("/jobs/claim", {}, d.deviceToken)).body.jobs;
  assert.deepEqual(second.map(j => j.id), ids.slice(5), "claimed jobs are never handed out again");
  assert.equal((await agent("/jobs/claim", {}, d.deviceToken)).body.jobs.length, 0);
  assert.equal(get(`restaurants/${B}/bridge_jobs/${ids[0]}`).status, "sent");
  assert.equal((await agent(`/jobs/${ids[0]}/result`, { ok: true }, d.deviceToken)).status, 200);
  assert.equal(get(`restaurants/${B}/bridge_jobs/${ids[0]}`).status, "done");
  assert.equal((await agent(`/jobs/${ids[0]}/result`, { ok: true }, d.deviceToken)).status, 409, "already closed");
  assert.equal((await agent(`/jobs/${ids[1]}/result`, { ok: false, error: "Paper out" }, d.deviceToken)).status, 200);
  assert.equal(get(`restaurants/${B}/bridge_jobs/${ids[1]}`).status, "failed"); assert.equal(get(`restaurants/${B}/bridge_jobs/${ids[1]}`).error, "Paper out");
  const other = await pairDevice("Other PC");
  assert.equal((await agent(`/jobs/${ids[2]}/result`, { ok: true }, other.deviceToken)).status, 404, "another device's job");
});

test("old jobs: queued past 10 minutes expire; sent but never confirmed become 'unconfirmed' and are NOT retried", async () => {
  reset();
  const d = await pairDevice(); await heartbeat(d);
  const make = async () => (await staff("/jobs", { kind: "test", deviceId: d.deviceId, printerId: "counter" })).body.id;
  const stale = await make(), taken = await make();
  admin.store.get(`restaurants/${B}/bridge_jobs/${stale}`).queuedAtMs = Date.now() - 11 * 60_000;
  const t = admin.store.get(`restaurants/${B}/bridge_jobs/${taken}`); t.status = "sent"; t.sentAtMs = Date.now() - 3 * 60_000;
  assert.deepEqual((await agent("/jobs/claim", {}, d.deviceToken)).body.jobs, []);
  assert.equal(get(`restaurants/${B}/bridge_jobs/${stale}`).status, "expired");
  assert.equal(get(`restaurants/${B}/bridge_jobs/${taken}`).status, "unconfirmed");
  assert.equal((await agent(`/jobs/${taken}/result`, { ok: true }, d.deviceToken)).status, 200, "a late confirmation still closes it");
});

test("pairing, queueing and revoking are audited; the log never holds a token or code", async () => {
  reset();
  const d = await pairDevice(); await heartbeat(d);
  await staff("/jobs", { kind: "test", deviceId: d.deviceId, printerId: "counter" }, CASHIER);
  await staff(`/devices/${d.deviceId}/revoke`, {});
  const logs = admin.readAll("auditLogs");
  for (const a of ["bridge_pairing_code_created", "bridge_device_paired", "bridge_job_queued", "bridge_device_revoked"]) assert.ok(logs.some(l => l.data.action === a), a);
  const dump = JSON.stringify(logs);
  assert.equal(dump.includes(d.deviceToken.split(".")[1]), false); assert.equal(dump.includes(d.code), false);
});
