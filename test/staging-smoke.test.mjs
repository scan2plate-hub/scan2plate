import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { testPort } from "./stubs/test-port.mjs";
const run = promisify(execFile);

process.env.RATE_LIMIT_SCALE = "50";
process.env.PORT = testPort(9100, 250);
process.env.RAZORPAY_KEY_ID = "rzp_test_stub";
process.env.RAZORPAY_KEY_SECRET = "secret_stub";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_stub";
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" });
process.env.FIREBASE_STORAGE_BUCKET = "stub.appspot.com";
register("./stubs/backend-loader.mjs", pathToFileURL(`${import.meta.dirname}/`));
await import("./stubs/firebase-admin-stub.mjs");
await import("../backend/server.js");
const BASE = `http://127.0.0.1:${process.env.PORT}`;
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }

const smoke = env => run(process.execPath, [new URL("../scripts/staging-smoke.mjs", import.meta.url).pathname], { env: { ...process.env, ...env } }).then(r => ({ code: 0, out: r.stdout }), e => ({ code: e.code, out: (e.stdout || "") + (e.stderr || "") }));

test("the smoke script's route list matches the real backend (no 404s), so it can be trusted against a deployment", async () => {
  const r = await smoke({ BACKEND_URL: BASE, ALLOW_OPEN_CORS: "1" });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /PASS {2}backend is up/); assert.match(r.out, /anonymous is refused: POST \/api\/hospital\/X\/doctors/);
  assert.doesNotMatch(r.out, /FAIL/);
});

test("it fails loudly when the backend is not there, and refuses to run without a URL", async () => {
  const down = await smoke({ BACKEND_URL: "http://127.0.0.1:9" });
  assert.equal(down.code, 1); assert.match(down.out, /FAIL {2}backend is up/);
  const none = await smoke({ BACKEND_URL: "" });
  assert.equal(none.code, 2);
});

test("the open-CORS check fails unless the owner opts out, because CORS_STRICT is still off by default", async () => {
  const r = await smoke({ BACKEND_URL: BASE, ALLOW_OPEN_CORS: "" });
  assert.match(r.out, /FAIL {2}CORS does not echo an unknown origin/);
});
