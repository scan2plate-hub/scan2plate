import test from "node:test";
import assert from "node:assert/strict";
import { validateDoctor, validatePatient, canMove, uhid, tokenDocId, isDate, daysBetween } from "../public/js/hospital-core.js";

test("doctor validation: fee, GST (default 0), daily limit", () => {
  const d = validateDoctor({ name: "Dr Rao", speciality: "ENT", fee: 500 });
  assert.equal(d.ok, true); assert.equal(d.value.gstPercent, 0); assert.equal(d.value.maxPerDay, 0); assert.equal(d.value.hsn, "999312");
  for (const bad of [{ name: "D", fee: 5 }, { name: "Dr Rao", fee: -1 }, { name: "Dr Rao", fee: "x" }, { name: "Dr Rao", fee: 5, gstPercent: 7 }, { name: "Dr Rao", fee: 5, maxPerDay: 1.5 }, { name: "Dr Rao", fee: 5, maxPerDay: 900 }]) assert.equal(validateDoctor(bad).ok, false, JSON.stringify(bad));
  assert.equal(validateDoctor({ name: "Dr Rao", fee: 0 }).ok, true, "a free clinic is allowed");
});

test("patient validation: phone, gender, and either a date of birth or an age", () => {
  const ok = { name: "Sita Devi", phone: "98765 43210", gender: "female", age: 34 };
  assert.equal(validatePatient(ok).value.phone, "9876543210");
  assert.equal(validatePatient({ ...ok, age: undefined, dob: "1990-05-01" }).ok, true);
  for (const bad of [{ ...ok, name: "S" }, { ...ok, phone: "123" }, { ...ok, gender: "" }, { ...ok, age: 150 }, { ...ok, age: 2.5 }, { ...ok, age: undefined }, { ...ok, dob: "1990-02-30" }]) assert.equal(validatePatient(bad).ok, false, JSON.stringify(bad));
  assert.doesNotMatch(validatePatient({ ...ok, name: "<b>Sita</b>" }).value.name, /[<>]/);
  assert.equal(validatePatient({ ...ok, age: 0 }).ok, true, "a newborn is age 0");
});

test("queue status flow and identifiers", () => {
  assert.equal(canMove("waiting", "in-consult"), true);
  assert.equal(canMove("in-consult", "done"), true);
  assert.equal(canMove("waiting", "done"), false);
  assert.equal(canMove("in-consult", "cancelled"), false);
  assert.equal(canMove("done", "waiting"), false);
  assert.equal(uhid(7), "P000007");
  assert.equal(tokenDocId("d1", "2027-01-05"), "d1_2027-01-05");
  assert.equal(isDate("2027-02-29"), false); assert.equal(daysBetween("2026-12-31", "2027-01-02"), 2);
});
