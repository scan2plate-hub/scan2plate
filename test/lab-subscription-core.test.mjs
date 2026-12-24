import test from "node:test";
import assert from "node:assert/strict";
import { labSubscription, planTrial, dayOf, addDays, daysBetween, LAB_GRACE_DAYS } from "../public/js/lab-subscription-core.js";
import { planAppliesTo, quotePlan, computeEndDate } from "../public/js/subscription-core.js";

const at = day => new Date(`${day}T06:00:00Z`);                 // midday in India
const lab = (extra = {}) => ({ status: "active", subscriptionStatus: "active", ...extra });

test("day helpers use calendar days", () => {
  assert.equal(dayOf("2026-05-10T00:00:00.000Z"), "2026-05-10"); assert.equal(dayOf({ toDate: () => new Date("2026-05-10T20:00:00Z") }), "2026-05-11", "evening UTC is already tomorrow in India");
  assert.equal(dayOf(null), ""); assert.equal(dayOf("nonsense"), "");
  assert.equal(addDays("2026-02-27", 3), "2026-03-02"); assert.equal(daysBetween("2026-05-01", "2026-05-31"), 30);
});

test("states: active, renewal notice, expiry day still works, grace, lapsed", () => {
  const now = at("2026-06-10");
  const s = expiry => labSubscription(lab({ planExpiryDate: expiry }), now);
  assert.deepEqual([s("2026-09-01").state, s("2026-09-01").locked], ["active", false]);
  assert.deepEqual([s("2026-06-17").state, s("2026-06-17").daysLeft], ["renewal_due", 7]);
  assert.equal(s("2026-06-18").state, "active", "8 days left is still quiet");
  assert.deepEqual([s("2026-06-10").state, s("2026-06-10").locked], ["renewal_due", false], "the expiry day is still a working day");
  const grace = s("2026-06-09");
  assert.deepEqual([grace.state, grace.locked, grace.graceEndsOn, grace.graceDaysLeft], ["grace", false, "2026-06-16", 6]);
  assert.equal(s(`2026-06-03`).state, "grace"); assert.equal(s("2026-06-03").graceDaysLeft, 0, "the last grace day");
  const lapsed = s("2026-06-02");
  assert.deepEqual([lapsed.state, lapsed.locked, lapsed.readOnly], ["lapsed", true, true]);
  assert.equal(LAB_GRACE_DAYS, 7);
});

test("suspended is locked and never read-only; a never-paid laboratory waits for its first payment", () => {
  const now = at("2026-06-10");
  const sus = labSubscription(lab({ status: "suspended", planExpiryDate: "2027-01-01" }), now);
  assert.deepEqual([sus.state, sus.locked, sus.readOnly], ["suspended", true, false]);
  assert.equal(labSubscription(lab({ subscriptionStatus: "suspended" }), now).state, "suspended");
  const fresh = labSubscription({ status: "active", subscriptionStatus: "expired", billingState: "awaiting_first_payment" }, now);
  assert.deepEqual([fresh.state, fresh.locked, fresh.readOnly], ["awaiting_payment", true, false]);
  assert.equal(labSubscription(lab(), now).state, "active", "no end date and not marked expired: hand-activated, unlimited, as before");
  const marked = labSubscription(lab({ subscriptionStatus: "expired", planExpiryDate: "2027-01-01" }), now);
  assert.deepEqual([marked.state, marked.locked, marked.readOnly], ["lapsed", true, true], "an explicit expired switch is respected even before the date");
});

test("trial: counts down, has no grace, and becomes plain active when a paid renewal moves the date past it", () => {
  const now = at("2026-06-10");
  const trial = labSubscription(lab({ planExpiryDate: "2026-06-24", trialEndsOn: "2026-06-24" }), now);
  assert.deepEqual([trial.state, trial.daysLeft, trial.locked], ["trial", 14, false]); assert.match(trial.message, /14 days left/);
  assert.match(labSubscription(lab({ planExpiryDate: "2026-06-11", trialEndsOn: "2026-06-11" }), now).message, /1 day left/);
  const ended = labSubscription(lab({ planExpiryDate: "2026-06-09", trialEndsOn: "2026-06-09" }), now);
  assert.deepEqual([ended.state, ended.locked, ended.readOnly], ["lapsed", true, true], "no grace after a free trial");
  assert.equal(labSubscription(lab({ planExpiryDate: "2027-06-24", trialEndsOn: "2026-06-24" }), now).state, "active", "paid after the trial");
  assert.equal(labSubscription(lab({ planExpiryDate: "2026-06-12", trialEndsOn: "2026-06-24" }), now).state, "trial", "still inside the trial window");
});

test("granting a trial: once, within limits, never over a longer plan or a suspended laboratory", () => {
  const now = at("2026-06-10");
  assert.deepEqual(planTrial(lab({ subscriptionStatus: "expired", billingState: "awaiting_first_payment" }), 14, now), { ok: true, trialEndsOn: "2026-06-24" });
  for (const bad of [0, 61, 1.5, "x", null]) assert.equal(planTrial(lab(), bad, now).ok, false, String(bad));
  assert.equal(planTrial(lab({ status: "suspended" }), 14, now).ok, false);
  assert.equal(planTrial(lab({ trialGrantedAt: "2026-01-01" }), 14, now).ok, false);
  assert.match(planTrial(lab({ planExpiryDate: "2026-12-01" }), 14, now).error, /longer than that trial/);
  assert.equal(planTrial(lab({ planExpiryDate: "2026-06-12" }), 14, now).ok, true, "an almost-ended plan may be extended by a trial");
});

test("laboratory plans use the existing plan rules: monthly, yearly (12 months), trial days. Prices here are fixtures, not real prices", () => {
  const plan = { id: "lab", name: "Laboratory", businessType: "laboratory", monthlyPrice: 100, yearlyPrice: 1000, trialDays: 14, active: true };
  assert.equal(planAppliesTo(plan, "laboratory"), true); assert.equal(planAppliesTo(plan, "restaurant"), false);
  const monthly = quotePlan({ plan, billingCycle: "monthly" }), yearly = quotePlan({ plan, billingCycle: "yearly" });
  assert.deepEqual([monthly.payable, monthly.totalMonths, yearly.payable, yearly.totalMonths, yearly.trialDays], [100, 1, 1000, 12, 14]);
  assert.equal(computeEndDate({ startDate: new Date("2026-06-10T00:00:00Z"), paidMonths: 12 }).toISOString().slice(0, 10), "2027-06-10");
});
