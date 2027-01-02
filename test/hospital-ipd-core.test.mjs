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
