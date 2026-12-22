import test from "node:test";
import assert from "node:assert/strict";
import { validatePackage, validatePhotographer, validateBooking, canMove, lockId, balanceOf, paymentStatus, isDate, isTime } from "../public/js/photo-core.js";

test("package, photographer and booking validation", () => {
  assert.equal(validatePackage({ name: "Gold", price: 50000 }).value.gstPercent, 18);
  assert.equal(validatePackage({ name: "Gold", price: 50000 }).value.hsn, "998383");
  for (const bad of [{ name: "G", price: 5 }, { name: "Gold", price: 0 }, { name: "Gold", price: 5, gstPercent: 7 }]) assert.equal(validatePackage(bad).ok, false);
  assert.equal(validatePhotographer({ name: "Arjun", phone: "98765 43210" }).value.phone, "9876543210");
  assert.equal(validatePhotographer({ name: "Arjun" }).ok, true);
  assert.equal(validatePhotographer({ name: "Arjun", phone: "123" }).ok, false);
  const good = { clientName: "Neha", phone: "9876543210", eventType: "wedding", eventDate: "2027-02-14" };
  assert.equal(validateBooking(good).ok, true);
  for (const bad of [{ ...good, clientName: "N" }, { ...good, phone: "1" }, { ...good, eventType: "party" }, { ...good, eventDate: "2027-02-30" }, { ...good, startTime: "25:00" }]) assert.equal(validateBooking(bad).ok, false, JSON.stringify(bad));
  assert.doesNotMatch(validateBooking({ ...good, venue: "<script>x</script>" }).value.venue, /[<>]/);
  assert.equal(isTime("09:30"), true); assert.equal(isTime("9:30"), false); assert.equal(isDate("2028-02-29"), true);
});

test("status flow only moves forward; cancelled and delivered are final", () => {
  assert.equal(canMove("enquiry", "confirmed"), true);
  assert.equal(canMove("confirmed", "shot"), true);
  assert.equal(canMove("shot", "delivered"), true);
  assert.equal(canMove("enquiry", "shot"), false);
  assert.equal(canMove("delivered", "cancelled"), false);
  assert.equal(canMove("cancelled", "confirmed"), false);
  assert.equal(canMove("confirmed", "enquiry"), false);
});

test("balance and payment status in exact paise", () => {
  assert.equal(balanceOf({ total: 1000.1, paid: 0.2 }), 999.9);
  assert.equal(balanceOf({ total: 100, paid: 150 }), 0);
  assert.equal(paymentStatus({ total: 100, paid: 0 }), "unpaid");
  assert.equal(paymentStatus({ total: 100, paid: 30 }), "part-paid");
  assert.equal(paymentStatus({ total: 100, paid: 100 }), "paid");
  assert.equal(lockId("p1", "2027-02-14"), "p1_2027-02-14");
});
