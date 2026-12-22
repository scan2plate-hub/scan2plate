import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.RATE_LIMIT_SCALE = "4";   // the limit is 5 a minute; 20 here covers the tests before the rate-limit test
process.env.PORT = testPort(10100, 100);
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
const send = body => fetch(`${BASE}/api/leads`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
const GOOD = { name: "Asha Verma", business: "City Care Clinic", category: "hospital", phone: "98765 43210", email: "Asha@Example.com", city: "Patna", software: "hospital", message: "Need OPD tokens." };
const leads = () => admin.readAll("leads");

test("a valid enquiry is stored once, normalised, with no login", async () => {
  admin.resetStore();
  const r = await send(GOOD);
  assert.equal(r.status, 201); assert.equal(r.body.success, true);
  const [l] = leads();
  assert.equal(l.data.phone, "9876543210"); assert.equal(l.data.email, "asha@example.com"); assert.equal(l.data.status, "new"); assert.equal(l.data.source, "home-page");
});

test("sending the same enquiry again the same day does not create a second one", async () => {
  admin.resetStore();
  await send(GOOD); const again = await send(GOOD);
  assert.equal(again.status, 200); assert.equal(leads().length, 1);
  await send({ ...GOOD, category: "gym" }); assert.equal(leads().length, 2, "a different business type is a different enquiry");
});

test("bad input is refused with a clear message and nothing is stored", async () => {
  admin.resetStore();
  for (const [over, re] of [[{ name: "" }, /name/i], [{ phone: "12345" }, /mobile/i], [{ email: "nope" }, /email/i], [{ category: "spaceship" }, /category/i], [{ city: "" }, /city/i], [{ software: "x" }, /software/i], [{ business: "" }, /business/i]]) {
    const r = await send({ ...GOOD, ...over });
    assert.equal(r.status, 400); assert.match(r.body.error, re);
  }
  assert.equal(leads().length, 0);
});

test("honeypot: a filled hidden field looks like success but stores nothing", async () => {
  admin.resetStore();
  const r = await send({ ...GOOD, website: "http://spam.example" });
  assert.equal(r.status, 200); assert.equal(r.body.success, true); assert.equal(leads().length, 0);
});

test("markup in text fields is stripped and long fields are cut", async () => {
  admin.resetStore();
  await send({ ...GOOD, name: "<script>x</script>Asha", message: "a".repeat(5000) });
  const [l] = leads();
  assert.doesNotMatch(l.data.name, /[<>]/); assert.equal(l.data.message.length, 600);
});

test("it is rate limited per address", async () => {
  admin.resetStore();
  let limited = 0;
  for (let i = 0; i < 12; i++) if ((await send({ ...GOOD, phone: `98765432${10 + i}` })).status === 429) limited++;
  assert.ok(limited > 0, "429 after the limit");
});
