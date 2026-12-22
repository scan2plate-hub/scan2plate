import test from "node:test";
import assert from "node:assert/strict";
import { validateTest, validatePatient, validateOrderTests, validateOrderDetails, settle, validatePaymentAmount, canMove, labNo, sampleNo, MAX_TESTS_PER_ORDER } from "../public/js/lab-core.js";

test("test validation: price, sample type, GST (default 0), report time, SAC default", () => {
  const t = validateTest({ name: "CBC", code: "cbc 01!", price: 350 });
  assert.equal(t.ok, true); assert.equal(t.value.code, "CBC01"); assert.equal(t.value.sampleType, "blood"); assert.equal(t.value.gstPercent, 0); assert.equal(t.value.turnaroundHours, 24); assert.equal(t.value.hsn, "999316");
  for (const bad of [{ name: "C", price: 5 }, { name: "CBC", price: -1 }, { name: "CBC", price: "x" }, { name: "CBC", price: 5, sampleType: "gold" }, { name: "CBC", price: 5, gstPercent: 7 }, { name: "CBC", price: 5, turnaroundHours: 1.5 }, { name: "CBC", price: 5, turnaroundHours: 9999 }]) assert.equal(validateTest(bad).ok, false, JSON.stringify(bad));
  assert.equal(validateTest({ name: "Free camp test", price: 0 }).ok, true);
  assert.equal(validateTest({ name: "<b>CBC</b>", price: 5 }).value.name, "b CBC /b");
});

test("patients use the same rules as the hospital front office", () => {
  assert.equal(validatePatient({ name: "Sita Devi", phone: "98765 43210", gender: "female", age: 34 }).ok, true);
  assert.equal(validatePatient({ name: "Sita Devi", phone: "123", gender: "female", age: 34 }).ok, false);
});

test("an order needs 1 to 30 distinct tests", () => {
  assert.equal(validateOrderTests([]).ok, false); assert.equal(validateOrderTests("a").ok, false); assert.equal(validateOrderTests(["", null]).ok, false);
  assert.deepEqual(validateOrderTests(["a", "a", " b "]).ids, ["a", "b"]);
  assert.equal(validateOrderTests(Array.from({ length: MAX_TESTS_PER_ORDER + 1 }, (_, i) => `t${i}`)).ok, false);
  assert.equal(validateOrderTests(Array.from({ length: MAX_TESTS_PER_ORDER }, (_, i) => `t${i}`)).ok, true);
});

test("home collection needs an address; the address is dropped otherwise", () => {
  assert.equal(validateOrderDetails({ homeCollection: true }).ok, false);
  assert.equal(validateOrderDetails({ homeCollection: true, collectionAddress: "12 MG Road, Patna" }).value.collectionAddress, "12 MG Road, Patna");
  assert.equal(validateOrderDetails({ homeCollection: false, collectionAddress: "ignored" }).value.collectionAddress, "");
  assert.equal(validateOrderDetails({ referredBy: "Dr <x> Rao" }).value.referredBy, "Dr x Rao");
});

test("settle works in whole paise: no 0.1 + 0.2 drift", () => {
  assert.deepEqual(settle(0.3, [{ amount: 0.1 }, { amount: 0.2 }]), { paid: 0.3, balance: 0, state: "paid" });
  assert.deepEqual(settle(1000, []), { paid: 0, balance: 1000, state: "unpaid" });
  assert.deepEqual(settle(1000, [{ amount: 400.5 }]), { paid: 400.5, balance: 599.5, state: "part" });
  assert.equal(settle(0, []).state, "unpaid", "a zero bill has nothing paid");
});

test("a payment must be positive, at most the balance, at most two decimals", () => {
  assert.equal(validatePaymentAmount(0, 100).ok, false); assert.equal(validatePaymentAmount(-5, 100).ok, false); assert.equal(validatePaymentAmount("x", 100).ok, false);
  assert.equal(validatePaymentAmount(100.01, 100).ok, false); assert.equal(validatePaymentAmount(10.123, 100).ok, false);
  assert.deepEqual(validatePaymentAmount(100, 100), { ok: true, amount: 100 }); assert.equal(validatePaymentAmount(0.07, 0.07).ok, true);
});

test("status flow only moves forward; cancel only before processing starts", () => {
  assert.equal(canMove("registered", "collected"), true); assert.equal(canMove("collected", "processing"), true);
  assert.equal(canMove("processing", "ready"), true); assert.equal(canMove("ready", "delivered"), true);
  assert.equal(canMove("registered", "ready"), false, "no skipping"); assert.equal(canMove("delivered", "ready"), false);
  assert.equal(canMove("registered", "cancelled"), true); assert.equal(canMove("collected", "cancelled"), true);
  assert.equal(canMove("processing", "cancelled"), false); assert.equal(canMove("ready", "cancelled"), false); assert.equal(canMove("cancelled", "registered"), false);
});

test("lab and sample numbers", () => {
  assert.equal(labNo(7), "L000007"); assert.equal(sampleNo("2026-01-05", 14), "260105-014"); assert.equal(sampleNo("2026-12-31", 1), "261231-001");
});
