import test from "node:test";
import assert from "node:assert/strict";
import { countBeds, bedCharge, stayDays, validateWard, validateRoom, validateBed, validateAdmission, validateDischarge, validateDischargeSummary } from "../public/js/hospital-core.js";

test("occupancy is measured against beds that could be used, and an empty or fully blocked ward is 0%, not a division by zero", () => {
  const beds = [{ status: "occupied" }, { status: "occupied" }, { status: "blocked" }, { status: "blocked" }, { status: "available" }, { status: "cleaning" }];
  const c = countBeds(beds);
  assert.deepEqual([c.total, c.occupied, c.blocked, c.usable, c.available, c.cleaning, c.occupancyPercent], [6, 2, 2, 4, 1, 1, 50]);
  assert.equal(countBeds([]).occupancyPercent, 0);
  assert.equal(countBeds([{ status: "blocked" }]).occupancyPercent, 0);
});

test("a bed's rate falls through bed, room, ward; an unset rate is not free but a zero rate is", () => {
  const ward = { bedChargePerDay: 1500 };
  assert.equal(bedCharge({ bedChargePerDay: null }, { bedChargePerDay: null }, ward), 1500);
  assert.equal(bedCharge({ bedChargePerDay: 0 }, { bedChargePerDay: 2000 }, ward), 0, "zero is a real price");
  assert.equal(bedCharge({ bedChargePerDay: "" }, { bedChargePerDay: 2500 }, ward), 2500);
  assert.equal(bedCharge(null, null, null), 0);
});

test("a stay bills the calendar days it crosses, never fewer than one", () => {
  assert.equal(stayDays("2026-03-01", "2026-03-03"), 3);
  assert.equal(stayDays("2026-03-01", "2026-03-01"), 1);
  assert.equal(stayDays("2026-03-01"), 1);
  assert.equal(stayDays(undefined, "2026-03-03"), 1);
  assert.equal(stayDays("2026-02-27", "2026-03-02"), 4, "across a month end");
});

test("ward, room and bed input is checked and cleaned", () => {
  assert.equal(validateWard({ name: "A" }).ok, false);
  assert.equal(validateWard({ name: "ICU", gender: "other" }).ok, false);
  assert.equal(validateWard({ name: "ICU", bedChargePerDay: -5 }).ok, false);
  const w = validateWard({ name: " <b>ICU</b> ", code: "icu", bedChargePerDay: "3500.456" });
  assert.equal(w.ok, true); assert.equal(w.value.code, "ICU"); assert.equal(w.value.bedChargePerDay, 3500.46); assert.ok(!/[<>]/.test(w.value.name));
  assert.equal(validateRoom({ name: "1", wardId: "w", roomType: "palace" }).ok, false);
  assert.equal(validateRoom({ name: "1", wardId: "w" }).value.bedChargePerDay, null, "an unset room rate stays unset");
  assert.equal(validateBed({ bedNo: "", wardId: "w" }).ok, false);
  assert.equal(validateBed({ bedNo: "B1", wardId: "w" }).ok, true);
});

test("admission, discharge and summary input", () => {
  assert.equal(validateAdmission({ patientId: "p", bedId: "b" }).ok, false, "a consultant is needed");
  assert.equal(validateAdmission({ patientId: "p", bedId: "b", doctorId: "d", attendantPhone: "123" }).ok, false);
  const a = validateAdmission({ patientId: "p", bedId: "b", doctorId: "d", attendantPhone: "+91 98765 43210", admissionType: "emergency" });
  assert.equal(a.ok, true); assert.equal(a.value.attendantPhone, "9876543210"); assert.equal(a.value.patientCategory, "General");
  assert.equal(validateAdmission({ patientId: "p", bedId: "b", doctorId: "d", admissionType: "weird" }).ok, false);
  assert.equal(validateDischarge({}).value.dischargeType, "discharged");
  assert.equal(validateDischarge({ dischargeType: "absconded" }).ok, false, "a note is needed");
  assert.equal(validateDischarge({ dischargeType: "absconded", note: "Security informed" }).ok, true);
  assert.equal(validateDischarge({ dischargeType: "bogus" }).ok, false);
  assert.equal(validateDischargeSummary({}).ok, false);
  assert.equal(validateDischargeSummary({ advice: "Rest", followUpDate: "31/12" }).ok, false);
  assert.equal(validateDischargeSummary({ advice: "Rest", followUpDate: "2026-12-31" }).ok, true);
});

import { chargeAmountPaise, rateForClass, summariseBill, validateTariff, validateChargeInput, validatePayment } from "../public/js/hospital-core.js";

test("a line discounts before tax and rounds once; an absent quantity is one, and a zero class rate is a real price", () => {
  assert.equal(chargeAmountPaise({ quantity: 2, ratePaise: 50000, discountPaise: 10000, gstPercent: 5 }), 94500);
  assert.equal(chargeAmountPaise({ ratePaise: 333, gstPercent: 18 }), 393, "one round at the end, not per component");
  assert.equal(chargeAmountPaise({ ratePaise: 1000, discountPaise: 99999 }), 0, "a discount larger than the line cannot go negative");
  const t = { ratePaise: 10000, rateByClass: { private: 25000, icu: 0 } };
  assert.deepEqual(["general", "private", "icu"].map(c => rateForClass(t, c)), [10000, 25000, 0]);
  assert.equal(rateForClass(null, "icu"), 0);
});

test("the bill is the sum of lines and receipts; reversals net out; balance and refund due are never negative", () => {
  const items = [{ chargeType: "bed", amountPaise: 100000 }, { chargeType: "ot", amountPaise: 500000 }, { chargeType: "ot", amountPaise: -500000 }];
  const s = summariseBill(items, [{ kind: "deposit", amountPaise: 30000 }, { kind: "payment", amountPaise: 90000 }, { kind: "refund", amountPaise: 5000 }]);
  assert.deepEqual([s.gross, s.received, s.balance, s.refundDue, s.byType.ot], [100000, 115000, 0, 15000, 0]);
  const owe = summariseBill([{ chargeType: "bed", amountPaise: 100000 }], [{ kind: "deposit", amountPaise: 40000 }]);
  assert.deepEqual([owe.balance, owe.refundDue, owe.deposits], [60000, 0, 40000]);
  assert.deepEqual(summariseBill(), { gross: 0, deposits: 0, payments: 0, refunds: 0, received: 0, balance: 0, refundDue: 0, byType: {} });
});

test("tariff, charge and payment input is checked", () => {
  assert.equal(validateTariff({ name: "X" }).ok, false);
  assert.equal(validateTariff({ name: "Scan", rate: 100, gstPercent: 7 }).ok, false);
  assert.equal(validateTariff({ name: "Scan", rate: 100, rateByClass: { palace: 5 } }).ok, false);
  assert.equal(validateTariff({ name: "Scan", rate: 99999999999 }).ok, false, "absurd amounts are refused");
  assert.equal(validateTariff({ name: "Scan", rate: "12.34" }).value.ratePaise, 1234, "rupees in, whole paise stored");
  assert.equal(validateChargeInput({ tariffId: "t", quantity: 0 }).ok, false);
  assert.equal(validateChargeInput({ tariffId: "t", quantity: 2, discount: -1 }).ok, false);
  assert.equal(validatePayment({ amount: 0 }).ok, false);
  assert.equal(validatePayment({ amount: 10, mode: "upi" }).ok, false, "a reference is needed");
  assert.equal(validatePayment({ amount: 10, mode: "upi", reference: "R1" }).value.amountPaise, 1000);
  assert.equal(validatePayment({ amount: 10, kind: "refund" }).ok, false, "a refund needs a reason");
  assert.equal(validatePayment({ amount: 10, kind: "bogus" }).ok, false);
});
