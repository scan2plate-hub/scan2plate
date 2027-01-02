import test from "node:test";
import { testPort } from "./stubs/test-port.mjs";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

process.env.PORT = testPort(6900, 90);
process.env.RAZORPAY_KEY_ID = "rzp_test_stub";
process.env.RAZORPAY_KEY_SECRET = "secret_stub";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_stub";
process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "stub", client_email: "a@b.c", private_key: "k" });
process.env.FIREBASE_STORAGE_BUCKET = "stub.appspot.com";
register("./stubs/backend-loader.mjs", pathToFileURL(`${import.meta.dirname}/`));

const admin = await import("./stubs/firebase-admin-stub.mjs");
await import("../backend/server.js");
const BASE = `http://127.0.0.1:${process.env.PORT}`;
// Wait for the server to accept connections instead of guessing a delay: a slow machine used to fail whole files here.
for (let i = 0; i < 100; i++) { try { await fetch(BASE); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }

const call = (method, path, body, token) => fetch(`${BASE}${path}`, {
  method,
  headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, body: await r.json() }));
const staff = (method, path, body) => call(method, `/api/restaurants/RST1/staff${path}`, body, "tok-owner");
function reset() {
  admin.resetStore(); admin.knownAuthEmails.clear(); admin.accountChanges.length = 0;
  admin.authUsers.set("tok-owner", { uid: "u-owner", email: "owner@example.com" });
  admin.seed("restaurants/RST1", { restaurantName: "One", adminUid: "u-owner" });
  admin.seed("restaurants/RST2", { restaurantName: "Two", adminUid: "u-other" });
  admin.knownAuthEmails.set("other@example.com", "u-other");
}

test("adding staff leaves a login that already exists alone", async () => {
  reset();
  const res = await staff("POST", "", { name: "Other", email: "other@example.com", password: "secret1", role: "waiter" });
  assert.deepEqual([res.status, res.body.code], [409, "email_in_use"]);
  assert.deepEqual(admin.accountChanges, []);
  assert.equal(admin.store.has("restaurants/RST1/users/other_example_com"), false);
});

test("a staff entry for someone else's login changes this business only", async () => {
  reset();
  admin.seed("restaurants/RST1/users/other_example_com", { uid: "u-other", email: "other@example.com", name: "O", role: "waiter", status: "active" });
  admin.seed("restaurantStaff/u-other", { restaurantId: "RST2", uid: "u-other", status: "active" });
  assert.equal((await staff("PATCH", "/u-other", { name: "Renamed", status: "inactive" })).status, 200);
  assert.equal((await staff("POST", "/u-other/reactivate", {})).status, 200);
  assert.equal((await staff("POST", "/u-other/deactivate", {})).status, 200);
  assert.equal((await staff("DELETE", "/u-other")).status, 200);
  assert.deepEqual(admin.accountChanges, []);
  assert.equal(admin.store.get("restaurantStaff/u-other").status, "active");
  assert.equal(admin.store.has("restaurants/RST1/users/other_example_com"), false);
});

test("a business still manages the staff logins it created", async () => {
  reset();
  const add = password => staff("POST", "", { name: "Meena", email: "meena@example.com", password, role: "cashier" });
  assert.equal((await add("first-one")).status, 200);
  assert.equal((await add("second-one")).status, 200);
  const uid = encodeURIComponent("uid-meena@example.com");
  await staff("POST", `/${uid}/deactivate`, {});
  await staff("POST", `/${uid}/reactivate`, {});
  await staff("POST", `/${uid}/deactivate`, {});
  assert.equal((await staff("DELETE", `/${uid}`)).status, 200);
  assert.deepEqual(admin.accountChanges.map(c => c.deleted ? "deleted" : c.change.disabled), [false, true, false, true, "deleted"]);
});
