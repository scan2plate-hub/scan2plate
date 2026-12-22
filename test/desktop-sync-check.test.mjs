import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { runSyncPass, buildCheckExistingScript } = require("../desktop/src/syncExecutor.js");

const order = (id, extra = {}) => ({ offlineId: id, restaurantId: "R1", tableNo: "T1", items: [], subtotal: 100, discount: 0, tax: 0, total: 100, paymentMethod: "cash", paymentStatus: "paid", businessDate: "2026-12-22", createdAt: "x", ...extra });
function fakeDb(pending) {
  const log = { synced: [], failed: [] };
  return { log, listPendingOrders: () => pending, markSynced: (id, fid) => log.synced.push([id, fid]), markSyncFailed: (id, e) => log.failed.push([id, e]) };
}

test("the already-uploaded check is scoped to the restaurant, as the staff-only listing rule requires", () => {
  const script = buildCheckExistingScript(["a", "b"], "R1");
  assert.match(script, /where\("restaurantId", "==", "R1"\)/);
  assert.match(script, /where\("offlineId", "in", batch\)/);
});

test("when the check is refused NOTHING is uploaded and nothing is marked failed (no duplicate bills)", async () => {
  const db = fakeDb([order("a"), order("b")]);
  const scripts = [];
  const wc = { executeJavaScript: async script => { scripts.push(script); return { ok: false, error: "Missing or insufficient permissions." }; } };
  const r = await runSyncPass(wc, db, "R1");
  assert.equal(scripts.length, 1, "only the check ran; no upload script was sent");
  assert.ok(!scripts.some(s => s.includes("addDoc(")));
  assert.deepEqual({ synced: r.synced, failed: r.failed, skipped: r.skipped, total: r.total }, { synced: 0, failed: 0, skipped: 2, total: 2 });
  assert.match(r.checkError, /permissions/);
  assert.deepEqual(db.log, { synced: [], failed: [] });
});

test("when the check itself throws, the pass also stops without uploading", async () => {
  const db = fakeDb([order("a")]);
  let calls = 0;
  const wc = { executeJavaScript: async () => { calls++; throw new Error("page not ready"); } };
  const r = await runSyncPass(wc, db, "R1");
  assert.equal(calls, 1); assert.equal(r.skipped, 1); assert.equal(r.synced, 0);
});

test("when the check works: an order that already exists is marked synced, only the missing one is uploaded", async () => {
  const db = fakeDb([order("a", { firebaseOrderId: "F1" }), order("b")]);
  const uploaded = [];
  const wc = { executeJavaScript: async script => {
    if (script.includes("getDocs(")) return { ok: true, existing: ["a"] };
    uploaded.push(script); return { ok: true, firebaseOrderId: "F2" };
  } };
  const r = await runSyncPass(wc, db, "R1");
  assert.equal(uploaded.length, 1);
  assert.deepEqual({ synced: r.synced, failed: r.failed }, { synced: 2, failed: 0 });
  assert.deepEqual(db.log.synced.map(x => x[0]).sort(), ["a", "b"]);
});

test("a failed upload after a good check is recorded as failed and retried later", async () => {
  const db = fakeDb([order("a")]);
  const wc = { executeJavaScript: async script => (script.includes("getDocs(") ? { ok: true, existing: [] } : { ok: false, error: "network" }) };
  const r = await runSyncPass(wc, db, "R1");
  assert.deepEqual({ synced: r.synced, failed: r.failed }, { synced: 0, failed: 1 });
  assert.deepEqual(db.log.failed, [["a", "network"]]);
});
