import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";

const WF = name => fs.readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");
// The shell of a named step, exactly as the workflow runs it.
function stepScript(text, stepName) {
  const lines = text.split("\n"), start = lines.findIndex(l => l.includes(`- name: ${stepName}`));
  assert.ok(start >= 0, `step "${stepName}" exists`);
  const run = lines.findIndex((l, i) => i > start && /^\s+run: \|\s*$/.test(l));
  const indent = lines[run + 1].match(/^\s*/)[0].length, body = [];
  for (let i = run + 1; i < lines.length && (lines[i].trim() === "" || lines[i].match(/^\s*/)[0].length >= indent); i++) body.push(lines[i].slice(indent));
  return body.join("\n");
}

test("the backup and uptime workflows carry no credential and use only secrets/vars references", () => {
  for (const f of ["backup-firestore", "uptime"]) {
    const t = WF(f);
    assert.ok(!/private_key|BEGIN PRIVATE|AIza|rzp_(live|test)_/.test(t), f);
    assert.ok(!/\t/.test(t), `${f} has no tabs`);
  }
  const b = WF("backup-firestore");
  assert.match(b, /secrets\.FIREBASE_SERVICE_ACCOUNT/); assert.match(b, /vars\.BACKUP_BUCKET/); assert.match(b, /gcloud firestore export/);
  assert.match(b, /overall_export_metadata/, "an export is only a backup once its metadata file exists");
  assert.match(b, /concurrency:/); assert.match(b, /cancel-in-progress: false/);
  assert.match(b, /permissions:\s*\n\s+contents: read/);
});

function runSetup({ event, secret = "", bucket = "" }) {
  const script = stepScript(WF("backup-firestore"), "Check the backup setup is complete").replaceAll("${{ github.event_name }}", event);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bk-")), "out");
  fs.writeFileSync(out, "");
  const r = spawnSync("bash", ["-c", script], { env: { PATH: process.env.PATH, FIREBASE_SERVICE_ACCOUNT: secret, BACKUP_BUCKET: bucket, GITHUB_OUTPUT: out }, encoding: "utf8" });
  return { code: r.status, out: r.stdout, ready: fs.readFileSync(out, "utf8").trim() };
}
test("backup setup check: scheduled runs skip quietly when unconfigured, manual runs fail loudly, bad values are caught", () => {
  const good = { secret: '{"type":"service_account"}', bucket: "scan2plate-backups" };
  let r = runSetup({ event: "schedule" }); assert.equal(r.code, 0); assert.equal(r.ready, "ready=false"); assert.match(r.out, /::warning/);
  r = runSetup({ event: "workflow_dispatch" }); assert.equal(r.code, 1); assert.match(r.out, /::error/);
  r = runSetup({ event: "schedule", secret: good.secret }); assert.equal(r.ready, "ready=false", "bucket missing");
  r = runSetup({ event: "workflow_dispatch", ...good, bucket: "gs://x" }); assert.equal(r.code, 1, "gs:// prefix refused");
  r = runSetup({ event: "workflow_dispatch", ...good, bucket: "a/b" }); assert.equal(r.code, 1);
  r = runSetup({ event: "workflow_dispatch", secret: "/path/to/key.json", bucket: "ok-bucket" }); assert.equal(r.code, 1, "a pasted path is not a key");
  r = runSetup({ event: "schedule", ...good }); assert.equal(r.code, 0); assert.equal(r.ready, "ready=true");
});

async function runUptime(routes) {
  const server = http.createServer((req, res) => { const h = routes[req.url] || { code: 404, body: "" }; res.writeHead(h.code, { "Content-Type": "application/json" }); res.end(h.body || "{}"); });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`, cwd = fs.mkdtempSync(path.join(os.tmpdir(), "up-"));
  const script = stepScript(WF("uptime"), "Check");
  const code = await new Promise(resolve => { const p = spawn("bash", ["-c", script], { cwd, env: { PATH: process.env.PATH, BACKEND: base, SITE: base, RETRY_WAIT: "0" }, stdio: "pipe" }); let out = ""; p.stdout.on("data", d => out += d); p.on("close", c => resolve({ c, out })); });
  server.close(); return code;
}
test("uptime check passes on a healthy backend and fails on each wrong answer", async () => {
  const ok = { "/api/health": { code: 200, body: '{"ok":true,"firebaseAdminReady":true}' }, "/api/hospital/uptime-check/staff": { code: 401 }, "/": { code: 200, body: "<html>" } };
  assert.equal((await runUptime(ok)).c, 0);
  let r = await runUptime({ ...ok, "/api/hospital/uptime-check/staff": { code: 404 } }); assert.equal(r.c, 1); assert.match(r.out, /Hospital routes deployed/);
  r = await runUptime({ ...ok, "/api/health": { code: 200, body: '{"ok":true,"firebaseAdminReady":false}' } }); assert.equal(r.c, 1); assert.match(r.out, /Firebase Admin is not ready/);
  r = await runUptime({ ...ok, "/api/health": { code: 503 } }); assert.equal(r.c, 1);
  r = await runUptime({ ...ok, "/": { code: 500 } }); assert.equal(r.c, 1); assert.match(r.out, /Website/);
});
