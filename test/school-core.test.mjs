import test from "node:test";
import assert from "node:assert/strict";
import { validateClass, validateStudent, validateFee, validateMarks, concessionedAmount, outstanding, chargeStatus, allocatePayment, overdue, attendanceSummary, admissionNo, isDate, daysBetween } from "../public/js/school-core.js";

test("class, student and fee validation", () => {
  assert.equal(validateClass({ name: "Class 5", section: "A" }).value.label, "Class 5 - A");
  assert.equal(validateClass({ name: "Nursery" }).value.label, "Nursery");
  assert.equal(validateClass({ name: "" }).ok, false);
  assert.equal(validateStudent({ name: "Anu", guardianName: "Ravi", guardianPhone: "98765 43210" }).value.guardianPhone, "9876543210");
  for (const bad of [{ name: "A", guardianName: "Ravi", guardianPhone: "9876543210" }, { name: "Anu", guardianName: "", guardianPhone: "9876543210" }, { name: "Anu", guardianName: "Ravi", guardianPhone: "123" }, { name: "Anu", guardianName: "Ravi", guardianPhone: "9876543210", dob: "2020-02-30" }, { name: "Anu", guardianName: "Ravi", guardianPhone: "9876543210", gender: "x" }]) assert.equal(validateStudent(bad).ok, false, JSON.stringify(bad));
  assert.doesNotMatch(validateStudent({ name: "<b>Anu</b>", guardianName: "Ravi", guardianPhone: "9876543210" }).value.name, /[<>]/);
  assert.equal(validateFee({ name: "Tuition", amount: 1500, dueDate: "2026-04-10" }).ok, true);
  for (const bad of [{ name: "T", amount: 5, dueDate: "2026-04-10" }, { name: "Tuition", amount: 0, dueDate: "2026-04-10" }, { name: "Tuition", amount: 5, dueDate: "2026-13-10" }]) assert.equal(validateFee(bad).ok, false);
  assert.equal(admissionNo(12), "A00012");
  assert.equal(isDate("2027-02-29"), false); assert.equal(daysBetween("2026-01-01", "2026-01-31"), 30);
});

test("concession is rounded to the paisa and clamped", () => {
  assert.equal(concessionedAmount(1000, 25), 750);
  assert.equal(concessionedAmount(999.99, 33), 669.99);
  assert.equal(concessionedAmount(1000, 150), 0);
  assert.equal(concessionedAmount(1000, -5), 1000);
});

test("outstanding and status", () => {
  assert.equal(outstanding({ amount: 1000, paid: 250.5 }), 749.5);
  assert.equal(outstanding({ amount: 1000, paid: 0, status: "waived" }), 0);
  assert.equal(chargeStatus({ amount: 1000, paid: 0 }), "due");
  assert.equal(chargeStatus({ amount: 1000, paid: 400 }), "partial");
  assert.equal(chargeStatus({ amount: 1000, paid: 1000 }), "paid");
  assert.equal(overdue({ amount: 100, paid: 0, dueDate: "2026-04-01" }, "2026-04-02"), true);
  assert.equal(overdue({ amount: 100, paid: 100, dueDate: "2026-04-01" }, "2026-04-02"), false);
  assert.equal(overdue({ amount: 100, paid: 0, dueDate: "2026-04-02" }, "2026-04-02"), false, "due today is not overdue yet");
});

test("payments clear the oldest due date first, in whole paise, and report what could not be placed", () => {
  const charges = [{ id: "b", name: "May", amount: 500, paid: 0, dueDate: "2026-05-10" }, { id: "a", name: "April", amount: 500, paid: 100, dueDate: "2026-04-10" }, { id: "c", name: "Done", amount: 300, paid: 300, dueDate: "2026-03-10" }];
  let r = allocatePayment(charges, 600);
  assert.deepEqual(r.allocations.map(a => [a.chargeId, a.amount]), [["a", 400], ["b", 200]]); assert.equal(r.remaining, 0);
  r = allocatePayment(charges, 1000);
  assert.equal(r.remaining, 100, "more than owed (900)");
  r = allocatePayment(charges, 100, ["b"]);
  assert.deepEqual(r.allocations.map(a => a.chargeId), ["b"]);
  assert.equal(allocatePayment(charges, 0.1 + 0.2).allocations[0].amount, 0.3, "no floating-point drift");
});

test("attendance marks are validated against the class", () => {
  const ids = new Set(["s1", "s2"]);
  assert.equal(validateMarks({ s1: "p", s2: "A" }, ids).marks.s1, "P");
  assert.equal(validateMarks({ s9: "P" }, ids).ok, false);
  assert.equal(validateMarks({ s1: "X" }, ids).ok, false);
  assert.equal(validateMarks({}, ids).ok, false);
  assert.equal(validateMarks([], ids).ok, false);
  assert.deepEqual(attendanceSummary({ a: "P", b: "P", c: "A", d: "L" }), { present: 2, absent: 1, leave: 1, total: 4 });
});
