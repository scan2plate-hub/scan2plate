import test from "node:test";
import assert from "node:assert/strict";
import { isDate, addDays, daysBetween, planEnd, renewalStart, memberStatus, checkInDecision, memberCode, validatePlan, validateMember } from "../public/js/gym-core.js";

test("date arithmetic crosses months, years and leap days", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2027-02-28", 1), "2027-03-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(daysBetween("2026-01-01", "2026-03-01"), 59);
  assert.equal(isDate("2027-02-29"), false); assert.equal(isDate("2028-02-29"), true);
});

test("a plan covers its first and last day inclusive", () => {
  assert.equal(planEnd("2026-09-01", 30), "2026-09-30");
  assert.equal(planEnd("2026-09-01", 1), "2026-09-01");
  assert.equal(planEnd("2026-12-15", 365), "2027-12-14");
});

test("renewing early starts the day after the current end; renewing late starts today or the requested day, never the past", () => {
  assert.equal(renewalStart({ endDate: "2026-10-10" }, "2026-10-01"), "2026-10-11");
  assert.equal(renewalStart({ endDate: "2026-10-01" }, "2026-10-01"), "2026-10-02", "the last covered day still counts as covered");
  assert.equal(renewalStart({ endDate: "2026-09-01" }, "2026-10-01"), "2026-10-01");
  assert.equal(renewalStart({ endDate: "2026-09-01" }, "2026-10-01", "2026-10-05"), "2026-10-05");
  assert.equal(renewalStart({ endDate: "2026-09-01" }, "2026-10-01", "2026-09-20"), "2026-10-01", "no back-dating");
  assert.equal(renewalStart({}, "2026-10-01"), "2026-10-01");
});

test("member status words", () => {
  const t = "2026-10-01";
  assert.equal(memberStatus({}, t), "no-plan");
  assert.equal(memberStatus({ status: "inactive", endDate: "2027-01-01" }, t), "inactive");
  assert.equal(memberStatus({ startDate: "2026-09-01", endDate: "2026-09-30" }, t), "expired");
  assert.equal(memberStatus({ startDate: "2026-09-01", endDate: "2026-10-01" }, t), "expiring", "ends today: still in, but expiring");
  assert.equal(memberStatus({ startDate: "2026-09-01", endDate: "2026-10-08" }, t), "expiring");
  assert.equal(memberStatus({ startDate: "2026-09-01", endDate: "2026-10-09" }, t), "active");
  assert.equal(memberStatus({ startDate: "2026-10-05", endDate: "2026-11-05" }, t), "upcoming");
  assert.equal(memberStatus({ startDate: "2026-09-01", endDate: "2026-12-01", frozenFrom: "2026-09-30", frozenUntil: "2026-10-05" }, t), "frozen");
  assert.equal(memberStatus({ startDate: "2026-09-01", endDate: "2026-12-01", frozenFrom: "2026-09-20", frozenUntil: "2026-09-30" }, t), "active", "an ended freeze no longer blocks");
});

test("check-in is allowed only for active or expiring members, with a reason otherwise", () => {
  const t = "2026-10-01";
  assert.deepEqual(checkInDecision({ startDate: "2026-09-01", endDate: "2026-10-04" }, t), { ok: true, status: "expiring", reason: "", daysLeft: 3 });
  assert.equal(checkInDecision({ startDate: "2026-09-01", endDate: "2026-09-30" }, t).ok, false);
  assert.match(checkInDecision({ startDate: "2026-09-01", endDate: "2026-09-30" }, t).reason, /expired on 2026-09-30/);
  assert.match(checkInDecision({}, t).reason, /no membership/);
  assert.match(checkInDecision({ status: "inactive", endDate: "2027-01-01" }, t).reason, /switched off/);
});

test("member codes and validation", () => {
  assert.equal(memberCode(7), "M00007");
  assert.equal(validatePlan({ name: "Monthly", durationDays: 30, price: 1500, gstPercent: 18 }).ok, true);
  for (const bad of [{ name: "", durationDays: 30, price: 1 }, { name: "Mo", durationDays: 0, price: 1 }, { name: "Mo", durationDays: 1.5, price: 1 }, { name: "Mo", durationDays: 30, price: 0 }, { name: "Mo", durationDays: 30, price: 5, gstPercent: 7 }, { name: "Mo", durationDays: 2000, price: 5 }]) assert.equal(validatePlan(bad).ok, false, JSON.stringify(bad));
  assert.equal(validateMember({ name: "Ravi", phone: "98765 43210" }).value.phone, "9876543210");
  for (const bad of [{ name: "R", phone: "9876543210" }, { name: "Ravi", phone: "123" }, { name: "Ravi", phone: "9876543210", gender: "x" }, { name: "Ravi", phone: "9876543210", dob: "2020-02-30" }, { name: "Ravi", phone: "9876543210", emergencyPhone: "12" }]) assert.equal(validateMember(bad).ok, false, JSON.stringify(bad));
  assert.doesNotMatch(validateMember({ name: "<b>Ravi</b>", phone: "9876543210" }).value.name, /[<>]/);
});
