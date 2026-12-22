import test from "node:test";
import assert from "node:assert/strict";
import { parseTime, formatTime, isDate, overlaps, findConflict, freeSlots, validateService, validateStylist, validateHours, validateCustomer, bookingSpan, commissionFor, nowMinutesIST } from "../public/js/salon-core.js";

test("times parse strictly and round-trip", () => {
  assert.equal(parseTime("00:00"), 0); assert.equal(parseTime("23:59"), 1439); assert.equal(parseTime("10:30"), 630);
  for (const bad of ["24:00", "10:60", "9:30", "10.30", "", null, "10:30:00"]) assert.equal(parseTime(bad), null, String(bad));
  assert.equal(formatTime(630), "10:30"); assert.equal(formatTime(65), "01:05");
  assert.equal(nowMinutesIST(new Date("2026-09-30T18:30:00Z")), 0, "18:30 UTC is midnight IST");
});

test("dates are real calendar dates", () => {
  assert.equal(isDate("2028-02-29"), true); assert.equal(isDate("2027-02-29"), false); assert.equal(isDate("2026-13-01"), false); assert.equal(isDate("26-01-01"), false);
});

test("bookings that merely touch do not overlap; real overlaps do", () => {
  assert.equal(overlaps(600, 660, 660, 720), false);
  assert.equal(overlaps(600, 660, 659, 720), true);
  assert.equal(overlaps(600, 720, 630, 650), true, "containment");
  assert.equal(overlaps(600, 660, 540, 600), false);
});

test("conflicts ignore cancelled, completed and no-show bookings and the booking being moved", () => {
  const day = [
    { id: "a", status: "booked", startMin: 600, endMin: 660 },
    { id: "b", status: "cancelled", startMin: 660, endMin: 720 },
    { id: "c", status: "no_show", startMin: 720, endMin: 780 },
    { id: "d", status: "completed", startMin: 780, endMin: 840 }
  ];
  assert.equal(findConflict(day, 620, 640).id, "a");
  assert.equal(findConflict(day, 660, 840), null);
  assert.equal(findConflict(day, 600, 660, "a"), null, "moving a booking onto its own slot is fine");
});

test("free slots respect hours, duration, existing bookings and the current time", () => {
  const day = [{ id: "a", status: "booked", startMin: 11 * 60, endMin: 12 * 60 }];
  const slots = freeSlots(day, { open: "10:00", close: "13:00", duration: 60 });
  assert.deepEqual(slots, ["10:00", "12:00"], "10:15-11:15 hits the 11:00 booking; 12:00-13:00 just fits");
  assert.deepEqual(freeSlots([], { open: "10:00", close: "11:00", duration: 90 }), []);
  assert.deepEqual(freeSlots([], { open: "10:00", close: "11:00", duration: 30, notBefore: 10 * 60 + 20 }), ["10:30"]);
});

test("service, stylist, hours and customer validation", () => {
  assert.equal(validateService({ name: "Haircut", durationMin: 30, price: 300, gstPercent: 18 }).ok, true);
  for (const bad of [{ name: "", durationMin: 30, price: 1 }, { name: "Cut", durationMin: 32, price: 1 }, { name: "Cut", durationMin: 0, price: 1 }, { name: "Cut", durationMin: 30, price: 0 }, { name: "Cut", durationMin: 30, price: 5, gstPercent: 7 }, { name: "Cut", durationMin: 605, price: 5 }]) assert.equal(validateService(bad).ok, false, JSON.stringify(bad));
  assert.equal(validateStylist({ name: "Asha", commissionPercent: 25, phone: "98765 43210" }).value.phone, "9876543210");
  for (const bad of [{ name: "A" }, { name: "Asha", commissionPercent: 101 }, { name: "Asha", commissionPercent: -1 }, { name: "Asha", phone: "123" }]) assert.equal(validateStylist(bad).ok, false);
  assert.equal(validateHours({ open: "10:00", close: "20:00" }).ok, true);
  assert.equal(validateHours({ open: "10:00", close: "10:30" }).ok, false);
  assert.equal(validateHours({ open: "x", close: "20:00" }).ok, false);
  assert.equal(validateCustomer({ name: "Ravi", phone: "9876543210" }, { requirePhone: true }).ok, true);
  assert.equal(validateCustomer({ name: "Ravi" }, { requirePhone: true }).ok, false);
  assert.equal(validateCustomer({}, {}).ok, true, "walk-in without details is fine");
  assert.doesNotMatch(validateService({ name: "<b>Cut</b>", durationMin: 30, price: 5 }).value.name, /[<>]/);
});

test("booking span adds service durations; commission is a share of the taxable value", () => {
  assert.deepEqual(bookingSpan(600, [{ durationMin: 30 }, { durationMin: 45 }]), { duration: 75, endMin: 675 });
  assert.equal(commissionFor(254.24, 20), 50.85);
  assert.equal(commissionFor(100, 0), 0);
});
