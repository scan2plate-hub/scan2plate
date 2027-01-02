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

import { expiryMonth, expiryState, allocateFefo, usableStock, expiredStock, needsReorder, validateDrug, validateBatchReceipt, validateDispense } from "../public/js/hospital-core.js";

test("a drug is usable to the last day of its expiry month, warned 90 days ahead, and undated stock is unknown", () => {
  assert.equal(expiryMonth("2026-03"), "2026-03"); assert.equal(expiryMonth("2026-03-17"), "2026-03"); assert.equal(expiryMonth("2026-13"), ""); assert.equal(expiryMonth("2026-02-30"), ""); assert.equal(expiryMonth("03/2026"), "");
  assert.equal(expiryState("2026-03", "2026-03-31"), "expiring", "still usable on the 31st");
  assert.equal(expiryState("2026-03", "2026-04-01"), "expired");
  assert.equal(expiryState("2026-12", "2026-03-01"), "ok");
  assert.equal(expiryState("2026-05", "2026-03-10"), "expiring"); assert.equal(expiryState("2026-06", "2026-03-10"), "ok", "112 days out");
  assert.equal(expiryState("", "2026-03-10"), "unknown");
  assert.equal(expiryState("2024-02", "2024-02-29"), "expiring", "leap day");
});

test("stock goes out first-expiry-first-out; expired and empty batches are never picked; a shortfall is reported, not hidden", () => {
  const batches = [{ id: "late", batchNo: "L", quantity: 10, expiryMonth: "2027-01" }, { id: "soon", batchNo: "S", quantity: 5, expiryMonth: "2026-06" }, { id: "old", batchNo: "O", quantity: 99, expiryMonth: "2025-01" }, { id: "none", batchNo: "N", quantity: 7, expiryMonth: "" }, { id: "empty", batchNo: "E", quantity: 0, expiryMonth: "2026-04" }];
  const a = allocateFefo(batches, 12, "2026-03-10");
  assert.deepEqual(a.picks.map(p => [p.batchId, p.take]), [["soon", 5], ["late", 7]]); assert.equal(a.complete, true);
  const b = allocateFefo(batches, 30, "2026-03-10");
  assert.deepEqual([b.allocated, b.shortBy, b.complete], [22, 8, false]); assert.ok(!b.picks.some(p => p.batchId === "old"), "expired stock is never used to fill a shortfall");
  assert.deepEqual(b.picks.map(p => p.batchId), ["soon", "late", "none"], "undated stock goes last");
  assert.equal(allocateFefo(batches, 0, "2026-03-10").complete, false);
  assert.equal(allocateFefo(batches, 2.9, "2026-03-10").allocated, 2, "whole units only");
  assert.deepEqual([usableStock(batches, "2026-03-10"), expiredStock(batches, "2026-03-10")], [22, 99]);
  assert.equal(needsReorder({ reorderLevel: 30 }, batches, "2026-03-10"), true, "99 expired units do not hide a shortage");
  assert.equal(needsReorder({ reorderLevel: 0 }, [], "2026-03-10"), false);
});

test("drug, goods-received and dispense input", () => {
  assert.equal(validateDrug({ name: "P" }).ok, false); assert.equal(validateDrug({ name: "Crocin", reorderLevel: -1 }).ok, false); assert.equal(validateDrug({ name: "Crocin", form: "powder" }).ok, false);
  assert.equal(validateDrug({ name: "Crocin", isScheduleH: true }).value.isScheduleH, true);
  const ok = { drugId: "d", batchNo: "ab1", expiry: "2027-03", quantity: 10, rate: 2.5, mrp: 3 };
  assert.equal(validateBatchReceipt(ok, "2026-03-10").value.batchNo, "AB1"); assert.equal(validateBatchReceipt(ok, "2026-03-10").value.ratePaise, 250);
  for (const bad of [{ expiry: "" }, { expiry: "2026-01" }, { quantity: 0 }, { quantity: 2.5 }, { rate: 0 }, { rate: 5 }, { batchNo: "" }, { drugId: "" }]) assert.equal(validateBatchReceipt({ ...ok, ...bad }, "2026-03-10").ok, false, JSON.stringify(bad));
  assert.equal(validateDispense({ drugId: "d", quantity: 2 }).ok, false, "needs an admission or a prescription");
  assert.equal(validateDispense({ drugId: "d", quantity: 2, admissionId: "a", prescriptionId: "p" }).ok, false);
  assert.equal(validateDispense({ drugId: "d", quantity: 2, admissionId: "a" }).ok, true);
  assert.equal(validateDispense({ drugId: "d", quantity: 0, admissionId: "a" }).ok, false);
});

import { validateInvestigationOrder, validateResult, validateSendOut } from "../public/js/hospital-core.js";

test("investigation orders, results and send-outs are checked; blank result lines are dropped, nothing is computed", () => {
  assert.equal(validateInvestigationOrder({}).ok, false); assert.equal(validateInvestigationOrder({ tariffId: "t", priority: "asap" }).ok, false);
  assert.equal(validateInvestigationOrder({ tariffId: "t" }).value.priority, "routine");
  const ok = validateResult({ rows: [{ parameter: " Hb ", value: "11.2", unit: "g/dL", referenceRange: "12-16" }, { parameter: "", value: "" }] }, "lab");
  assert.equal(ok.ok, true); assert.deepEqual(ok.value.rows, [{ parameter: "Hb", value: "11.2", unit: "g/dL", referenceRange: "12-16" }]);
  assert.deepEqual(Object.keys(ok.value.rows[0]).sort(), ["parameter", "referenceRange", "unit", "value"], "no flag or interpretation field exists");
  assert.equal(validateResult({ rows: [] }, "lab").ok, false); assert.equal(validateResult({ rows: [{ parameter: "Hb" }] }, "lab").ok, false);
  assert.equal(validateResult({ rows: Array.from({ length: 61 }, (_, i) => ({ parameter: `p${i}`, value: "1" })) }, "lab").ok, false);
  assert.equal(validateResult({}, "radiology").ok, false); assert.equal(validateResult({ impression: "Typed" }, "radiology").ok, true);
  assert.equal(validateResult({ rows: [{ parameter: "<b>x</b>", value: "1" }] }, "lab").value.rows[0].parameter.includes("<"), false);
  assert.equal(validateSendOut({ labName: "City Lab" }).ok, false, "consent is required"); assert.equal(validateSendOut({ consent: true }).ok, false);
  assert.equal(validateSendOut({ labName: "City Lab", consent: true }).ok, true); assert.equal(validateSendOut({ labName: "City Lab", consent: "yes" }).ok, false, "only a real yes");
});

import { validateObservation, validateEmergencyCase, validateEmergencyClose, validateOtBooking, validateOtRecord, TRIAGE_LEVELS } from "../public/js/hospital-core.js";

test("nursing observations are kept as entered; only typing slips are refused; nothing is scored", () => {
  assert.equal(validateObservation({}).ok, false);
  const ok = validateObservation({ temperatureC: "37.24", pulse: "88", systolic: 120, diastolic: 80, note: " ok " });
  assert.equal(ok.ok, true); assert.equal(ok.value.temperatureC, 37.2); assert.equal(ok.value.pulse, 88); assert.equal(ok.value.spo2, "");
  assert.equal(validateObservation({ pulse: 150 }).ok, true, "a high value is recorded, not judged");
  assert.equal(validateObservation({ temperatureC: 370 }).ok, false); assert.equal(validateObservation({ spo2: 101 }).ok, false); assert.equal(validateObservation({ pulse: "abc" }).ok, false);
  assert.equal(validateObservation({ systolic: 120 }).ok, false); assert.equal(validateObservation({ systolic: 80, diastolic: 120 }).ok, false);
  assert.equal(validateObservation({ note: "Only a note" }).ok, true);
  assert.ok(!Object.keys(ok.value).some(k => /flag|alert|score|warn|news|mews/i.test(k.replace("painScore", ""))));
});
test("emergency and theatre inputs are checked", () => {
  assert.equal(validateEmergencyCase({ name: "Unknown", complaint: "Fall" }).ok, true); assert.equal(validateEmergencyCase({ name: "Unknown", complaint: "Fall" }).value.triage, 0, "triage is never assumed");
  assert.equal(validateEmergencyCase({ complaint: "Fall" }).ok, false); assert.equal(validateEmergencyCase({ patientId: "p1" }).ok, false); assert.equal(validateEmergencyCase({ name: "X", complaint: "y", triage: 7 }).ok, false); assert.equal(validateEmergencyCase({ name: "X", complaint: "y", arrivalMode: "teleport" }).ok, false);
  assert.deepEqual(Object.keys(TRIAGE_LEVELS), ["1", "2", "3", "4", "5"]);
  assert.equal(validateEmergencyClose({ status: "lama" }).ok, false); assert.equal(validateEmergencyClose({ status: "discharged" }).ok, true); assert.equal(validateEmergencyClose({ status: "x" }).ok, false);
  assert.equal(validateOtBooking({ procedure: "P", theatre: "OT-1", day: "2027-01-05", time: "10:30" }).ok, true);
  assert.equal(validateOtBooking({ procedure: "P", theatre: "OT-1", day: "5 Jan" }).ok, false); assert.equal(validateOtBooking({ procedure: "P", theatre: "OT-1", day: "2027-01-05", time: "25:00" }).ok, false); assert.equal(validateOtBooking({ theatre: "OT-1", day: "2027-01-05" }).ok, false);
  assert.equal(validateOtRecord({}).ok, false); assert.equal(validateOtRecord({ postOpNote: "n", consentTaken: true }).value.consentTaken, true);
});

import { validateStaff, validateAttendance, validateReportRange, summariseReport, toCsv, eachDay } from "../public/js/hospital-core.js";

test("reports add up recorded figures only: voids out, refunds subtracted, days outside the range ignored", () => {
  const r = summariseReport({
    visits: [{ date: "2027-01-01", status: "done" }, { date: "2027-01-01", status: "cancelled" }, { date: "2027-01-02", status: "waiting" }],
    bills: [{ date: "2027-01-01", total: 500.5, status: "paid", payment: { mode: "cash" } }, { date: "2027-01-01", total: 900, status: "void", payment: { mode: "cash" } }],
    payments: [{ date: "2027-01-02", kind: "deposit", amountPaise: 200000, mode: "upi" }, { date: "2027-01-02", kind: "refund", amountPaise: 50000, mode: "upi" }, { date: "2026-12-31", kind: "payment", amountPaise: 99900, mode: "cash" }],
    admissions: [{ admittedDay: "2027-01-01", dischargedDay: "2027-01-02" }, { admittedDay: "2026-12-20", dischargedDay: "2027-01-01" }],
    dispenses: [{ day: "2027-01-02", amountPaise: 1234 }], investigations: [{ orderedDay: "2027-01-01", department: "lab", status: "ordered" }, { orderedDay: "2027-01-01", department: "radiology", status: "cancelled" }],
    emergency: [{ arrivedDay: "2027-01-02", triage: 0 }], ot: [{ day: "2027-01-02", status: "cancelled" }, { day: "2027-01-02", status: "scheduled" }]
  }, "2027-01-01", "2027-01-02");
  assert.equal(r.days.length, 2); const t = r.totals;
  assert.deepEqual([t.opdVisits, t.opdCollectedPaise, t.admissions, t.discharges, t.ipdReceivedPaise, t.ipdRefundedPaise, t.ipdNetPaise, t.pharmacyPaise, t.labOrders, t.radiologyOrders, t.emergencyCases, t.operations], [2, 50050, 1, 2, 200000, 50000, 150000, 1234, 1, 0, 1, 1]);
  assert.deepEqual(r.collectionsByMode, { cash: 50050, upi: 150000 }); assert.deepEqual(r.emergencyByTriage, { 0: 1 });
  assert.equal(summariseReport({}, "2027-01-01", "2027-01-01").totals.opdVisits, 0);
});
test("CSV cells are quoted and protected from spreadsheet formulas", () => {
  const csv = toCsv([{ key: "a", label: "Name" }, { key: "b", label: "Amount" }], [{ a: '=HYPERLINK("x")', b: -5 }, { a: "Rao, Dr \"A\"", b: 0.5 }, { a: "+91 98", b: "" }]);
  assert.equal(csv, 'Name,Amount\r\n"\'=HYPERLINK(""x"")",-5\r\n"Rao, Dr ""A""",0.5\r\n\'+91 98,\r\n');
});
test("staff, attendance and report ranges are checked", () => {
  assert.equal(validateStaff({ name: "A" }).ok, false); assert.equal(validateStaff({ name: "Anita", department: "x" }).ok, false); assert.equal(validateStaff({ name: "Anita", phone: "123" }).ok, false);
  const s = validateStaff({ name: " Anita ", department: "nursing", phone: "+91 98765 43210" }); assert.equal(s.ok, true); assert.equal(s.value.phone, "9876543210");
  assert.equal(validateAttendance({ day: "2027-01-05", marks: [{ staffId: "a", status: "present" }] }, "2027-01-02").ok, false, "future");
  assert.equal(validateAttendance({ day: "2027-01-01", marks: [{ staffId: "a", status: "late" }] }, "2027-01-02").ok, false); assert.equal(validateAttendance({ day: "2027-01-01", marks: [] }, "2027-01-02").ok, false);
  assert.equal(validateAttendance({ day: "2027-01-01", marks: [{ staffId: "a", status: "half_day" }] }, "2027-01-02").ok, true);
  assert.equal(validateReportRange({ from: "2027-01-01", to: "2027-01-31" }).ok, true); assert.equal(validateReportRange({ from: "2027-01-05", to: "2027-01-01" }).ok, false); assert.equal(validateReportRange({ from: "2027-01-01", to: "2027-06-30" }).ok, false); assert.equal(validateReportRange({ from: "2027-02-30", to: "2027-03-01" }).ok, false);
  assert.deepEqual(eachDay("2027-02-27", "2027-03-02"), ["2027-02-27", "2027-02-28", "2027-03-01", "2027-03-02"]);
});

import { validateHospitalProfile, setupSteps, ESTABLISHMENT_TYPES } from "../public/js/hospital-core.js";

test("hospital details are validated as typed; first-run steps decide readiness", () => {
  const ok = { establishmentType: "clinic", registrationNumber: "CEA/2026/1", declaredBeds: "12", contactPhone: "+91 98765 43210" };
  const r = validateHospitalProfile(ok); assert.equal(r.ok, true); assert.equal(r.value.declaredBeds, 12); assert.equal(r.value.contactPhone, "9876543210");
  assert.equal(validateHospitalProfile({ ...ok, establishmentType: "spa" }).ok, false); assert.equal(validateHospitalProfile({ ...ok, registrationNumber: "ab" }).ok, false);
  assert.equal(validateHospitalProfile({ ...ok, declaredBeds: "-3" }).ok, false); assert.equal(validateHospitalProfile({ ...ok, declaredBeds: "1.5" }).ok, false); assert.equal(validateHospitalProfile({ ...ok, contactPhone: "12" }).ok, false);
  assert.equal(validateHospitalProfile({ ...ok, gstin: "BAD" }, { isGstin: () => false }).ok, false); assert.equal(validateHospitalProfile({ ...ok, gstin: "x" }, { isGstin: () => true }).value.gstin, "X", "upper-cased");
  assert.equal(validateHospitalProfile({ ...ok, gstin: "" }, { isGstin: () => false }).ok, true, "blank GSTIN is fine");
  assert.equal(validateHospitalProfile({ ...ok, registrationNumber: "<b>REG1</b>" }).value.registrationNumber.includes("<"), false);
  assert.deepEqual(ESTABLISHMENT_TYPES, ["clinic", "polyclinic", "nursing_home", "hospital"]);
  assert.equal(setupSteps({}).ready, false); assert.equal(setupSteps({ profile: true }).ready, false); assert.equal(setupSteps({ profile: true, doctors: 1 }).ready, true, "beds, team, tariffs and drugs are optional");
  assert.equal(setupSteps({ profile: true, doctors: 1, beds: 2 }).done, 3); assert.equal(setupSteps({}).total, 6);
});
