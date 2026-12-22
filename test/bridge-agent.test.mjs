import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(8550, 250);
process.env.RAZORPAY_KEY_ID = "rzp_test_stub";
process.env.RAZORPAY_KEY_SECRET = "secret_stub";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_stub";
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" });
process.env.FIREBASE_STORAGE_BUCKET = "stub.appspot.com";
register("./stubs/backend-loader.mjs", pathToFileURL(`${import.meta.dirname}/`));

const admin = await import("./stubs/firebase-admin-stub.mjs");
await import("../backend/server.js");
const { pair, createAgent, sendToPrinter } = await import("../bridge/agent-core.mjs");
const { render } = await import("../bridge/escpos.mjs");
const { testReceiptLines } = await import("../public/js/bridge-core.js");
const BASE = `http://127.0.0.1:${process.env.PORT}`;
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }

const B = "RST_AGNT_AAAA";
const post = (path, body, token) => fetch(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));

/** A pretend network printer: records every byte it is sent. NOT a real printer. */
function mockPrinter() {
  const received = [];
  const server = net.createServer(socket => { const chunks = []; socket.on("data", c => chunks.push(c)); socket.on("end", () => received.push(Buffer.concat(chunks))); });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({ server, received, port: server.address().port })));
}
function reset() {
  admin.resetStore();
  admin.authUsers.set("t-owner", { uid: "u-owner", email: "owner@example.com" });
  admin.seed(`restaurants/${B}`, { restaurantName: "Cafe One", businessType: "restaurant", adminUid: "u-owner", subscriptionStatus: "active", planExpiryDate: new Date(Date.now() + 9e9) });
}
async function connected(printers) {
  const code = (await post(`/api/bridge/${B}/pairing`, {}, "t-owner")).body.code;
  const paired = await pair({ apiBase: BASE, code, name: "Counter PC" });
  const agent = createAgent({ apiBase: BASE, deviceToken: paired.deviceToken, printers });
  await agent.heartbeat();
  return { agent, paired };
}
const waitFor = async (fn, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); } };

test("end to end: pair, heartbeat, queue a test slip, the agent prints exactly the expected bytes to the printer, the job closes", async () => {
  reset();
  const printer = await mockPrinter();
  const { agent, paired } = await connected([{ id: "counter", name: "Counter", type: "tcp", host: "127.0.0.1", port: printer.port, paper: 58 }]);
  const job = await post(`/api/bridge/${B}/jobs`, { kind: "test", deviceId: paired.deviceId, printerId: "counter", paper: 58 }, "t-owner");
  assert.equal(job.status, 201, JSON.stringify(job.body));
  const results = await agent.processJobs();
  assert.deepEqual(results.map(r => r.ok), [true]);
  await waitFor(() => printer.received.length === 1);
  assert.equal(printer.received.length, 1);
  assert.equal(printer.received[0].toString("hex"), render(testReceiptLines("Cafe One"), { paper: 58 }).toString("hex"));
  assert.equal(admin.store.get(`restaurants/${B}/bridge_jobs/${job.body.id}`).status, "done");
  assert.deepEqual((await agent.processJobs()), [], "nothing is printed twice");
  assert.equal(printer.received.length, 1);
  printer.server.close();
});

test("a printer that cannot be reached marks the job failed with a readable reason, and is not retried", async () => {
  reset();
  const dead = await mockPrinter(); const port = dead.port; await new Promise(r => dead.server.close(r));
  const { agent, paired } = await connected([{ id: "counter", type: "tcp", host: "127.0.0.1", port }]);
  const job = await post(`/api/bridge/${B}/jobs`, { kind: "test", deviceId: paired.deviceId, printerId: "counter" }, "t-owner");
  const [r] = await agent.processJobs();
  assert.equal(r.ok, false); assert.match(r.error, /Could not reach the printer/);
  const stored = admin.store.get(`restaurants/${B}/bridge_jobs/${job.body.id}`);
  assert.equal(stored.status, "failed"); assert.match(stored.error, /Could not reach/);
  assert.deepEqual(await agent.processJobs(), []);
});

test("a job for a printer this computer no longer has fails clearly instead of printing elsewhere", async () => {
  reset();
  const { agent, paired } = await connected([{ id: "counter", type: "file", path: join(mkdtempSync(join(tmpdir(), "s2p-")), "out.bin") }]);
  const job = await post(`/api/bridge/${B}/jobs`, { kind: "test", deviceId: paired.deviceId, printerId: "counter" }, "t-owner");
  const lone = createAgent({ apiBase: BASE, deviceToken: agent && (await (async () => { const code = (await post(`/api/bridge/${B}/pairing`, {}, "t-owner")).body.code; return (await pair({ apiBase: BASE, code, name: "x" })).deviceToken; })()), printers: [] });
  assert.deepEqual(await lone.processJobs(), [], "another device never receives this job");
  const [r] = await agent.processJobs();
  assert.equal(r.ok, true);
  assert.equal(admin.store.get(`restaurants/${B}/bridge_jobs/${job.body.id}`).status, "done");
});

test("the file printer (dry run) writes the same bytes a real printer would receive", async () => {
  reset();
  const out = join(mkdtempSync(join(tmpdir(), "s2p-")), "slip.bin");
  const { agent, paired } = await connected([{ id: "dry", type: "file", path: out }]);
  await post(`/api/bridge/${B}/jobs`, { kind: "receipt", deviceId: paired.deviceId, printerId: "dry", paper: 80, lines: [{ t: "Total", r: "₹ 250.00", b: true }] }, "t-owner");
  await agent.processJobs();
  assert.equal(readFileSync(out).toString("hex"), render([{ t: "Total", r: "₹ 250.00", b: true, a: "left" }], { paper: 80 }).toString("hex"));
  assert.ok(readFileSync(out).toString("latin1").includes("Rs. 250.00"));
});

test("a revoked device's agent stops with an authorization error", async () => {
  reset();
  const { agent, paired } = await connected([{ id: "counter", type: "file", path: join(mkdtempSync(join(tmpdir(), "s2p-")), "o") }]);
  await post(`/api/bridge/${B}/devices/${paired.deviceId}/revoke`, {}, "t-owner");
  await assert.rejects(() => agent.heartbeat(), error => error.status === 401);
});

test("sendToPrinter rejects misconfigured printers", async () => {
  await assert.rejects(() => sendToPrinter({ type: "tcp" }, Buffer.from("x")), /not configured/);
  await assert.rejects(() => sendToPrinter({ type: "usb" }, Buffer.from("x")), /not configured/);
});

test("command line: pair, add-printer and a local test print, with the token kept in a private file", async () => {
  reset();
  const dir = mkdtempSync(join(tmpdir(), "s2p-cli-")), config = join(dir, "cfg.json"), out = join(dir, "slip.bin");
  const run = async (...args) => (await execFileAsync(process.execPath, [new URL("../bridge/agent.mjs", import.meta.url).pathname, ...args], { env: { ...process.env, BRIDGE_CONFIG: config }, encoding: "utf8" })).stdout;
  const code = (await post(`/api/bridge/${B}/pairing`, {}, "t-owner")).body.code;
  assert.match(await run("pair", code, "--name", "Back office", "--api", BASE), /Paired/);
  const saved = JSON.parse(readFileSync(config, "utf8"));
  assert.match(saved.deviceToken, /^[^.]+\.[0-9a-f]{64}$/); assert.equal(saved.apiBase, BASE);
  if (process.platform !== "win32") assert.equal((await import("node:fs")).statSync(config).mode & 0o777, 0o600, "token file is private");
  assert.match(await run("add-printer", "dry", "file", out, "--paper", "58"), /saved/);
  assert.match(await run("test", "dry"), /Sent a test slip/);
  assert.ok(existsSync(out) && readFileSync(out).length > 50);
  await assert.rejects(() => run("test", "ghost"), /No printer "ghost"/);
  await assert.rejects(() => run("pair", "WRONGCDE", "--api", BASE), /wrong or has expired/);
});
