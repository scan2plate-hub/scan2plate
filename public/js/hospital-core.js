/* =========================================================
   HOSPITAL CORE: rules of the hospital FRONT-OFFICE application,
   no I/O. Shared by the backend (enforces) and the dashboard.

   SCOPE: patient registration, doctors, the daily OPD queue (tokens), OPD
   consultation billing, and (HMS slice 2) the doctor's consultation note and
   prescription for a visit. Clinical text is free text written by a qualified
   person: nothing here interprets it, flags it, suggests a diagnosis, or checks
   a drug. The vitals limits below are typing-error guards, not clinical ranges.
   Clinical records are read only by clinical roles, every read is audited by id,
   and nothing is ever hard-deleted. Test results and images are not stored here.

   A visit moves   waiting -> in-consult -> done   (or no-show / cancelled).
   Tokens are numbered per doctor per day, starting at 1.
========================================================= */
import { GST_RATES } from "./billing-core.js?v=s2p-92e38ce48375";
export { toPaise, toRupees, todayIST, financialYear, invoiceNumber, computeBill, PAYMENT_MODES } from "./billing-core.js?v=s2p-92e38ce48375";

export const VISIT_STATUSES = ["waiting", "in-consult", "done", "no-show", "cancelled"];
const NEXT = { waiting: ["in-consult", "no-show", "cancelled"], "in-consult": ["done"], done: [], "no-show": [], cancelled: [] };
export const BOOK_AHEAD_DAYS = 14;

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const money = value => { const n = Number(value); return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : NaN; };
export function isDate(value) {
  const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
export const canMove = (from, to) => (NEXT[from] || []).includes(to);
export const uhid = sequence => `P${String(sequence).padStart(6, "0")}`;
export const tokenDocId = (doctorId, date) => `${doctorId}_${date}`;

export function validateDoctor(input = {}) {
  const errors = [];
  const name = text(input.name, 80);
  if (name.length < 2) errors.push("Enter the doctor's name.");
  const speciality = text(input.speciality, 60);
  const fee = money(input.fee);
  if (Number.isNaN(fee)) errors.push("Enter a valid consultation fee (0 or more).");
  const gstPercent = input.gstPercent === undefined || input.gstPercent === "" ? 0 : Number(input.gstPercent);
  if (!GST_RATES.includes(gstPercent)) errors.push("Choose a valid GST rate.");
  const maxPerDay = input.maxPerDay === undefined || input.maxPerDay === "" ? 0 : Number(input.maxPerDay);
  if (!Number.isInteger(maxPerDay) || maxPerDay < 0 || maxPerDay > 500) errors.push("Daily patient limit must be a whole number from 0 (no limit) to 500.");
  const value = { name, speciality, fee, gstPercent, maxPerDay, hsn: text(input.hsn, 8) || "999312", active: input.active !== false };
  // Only when sent, so editing a doctor's fee never silently unlinks their login or blanks their registration number.
  if (input.registrationNumber !== undefined) value.registrationNumber = text(input.registrationNumber, 30);
  if (input.userUid !== undefined) value.userUid = text(input.userUid, 128);
  return { ok: !errors.length, errors, value };
}

export function validatePatient(input = {}) {
  const errors = [];
  const name = text(input.name, 100);
  if (name.length < 2) errors.push("Enter the patient's name.");
  const phone = String(input.phone || "").replace(/\D/g, "").slice(-10);
  if (phone.length !== 10) errors.push("Enter a valid 10-digit phone number (a relative's number is fine).");
  const gender = String(input.gender || "").toLowerCase();
  if (!["male", "female", "other"].includes(gender)) errors.push("Choose the patient's gender.");
  const dob = input.dob ? String(input.dob) : "";
  const age = input.age === undefined || input.age === "" ? null : Number(input.age);
  if (dob && !isDate(dob)) errors.push("Enter the date of birth as YYYY-MM-DD.");
  if (age !== null && (!Number.isInteger(age) || age < 0 || age > 120)) errors.push("Age must be a whole number from 0 to 120.");
  if (!dob && age === null) errors.push("Enter the date of birth or the age.");
  return { ok: !errors.length, errors, value: { name, phone, gender, dob, age: age === null ? "" : age, guardianName: text(input.guardianName, 100), address: text(input.address, 200) } };
}


/* ---------- consultation note and prescription (HMS slice 2) ---------- */
const longText = (value, max) => String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, " ").replace(/[ \t]+/g, " ").trim().slice(0, max);
// Typing-error guards only (a 3-digit value typed with a missing or extra digit); they say nothing about what is normal.
export const VITAL_LIMITS = {
  bpSystolic: [40, 300], bpDiastolic: [20, 200], pulse: [20, 300], respRate: [4, 80],
  tempC: [30, 45], spo2: [0, 100], weightKg: [0.3, 500], heightCm: [20, 250]
};
export const VITAL_LABEL = { bpSystolic: "Systolic BP (mmHg)", bpDiastolic: "Diastolic BP (mmHg)", pulse: "Pulse (per min)", respRate: "Respiratory rate (per min)", tempC: "Temperature (°C)", spo2: "SpO2 (%)", weightKg: "Weight (kg)", heightCm: "Height (cm)" };

export function validateConsultation(input = {}) {
  const errors = [], vitals = {};
  for (const [key, [lo, hi]] of Object.entries(VITAL_LIMITS)) {
    const raw = input.vitals?.[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < lo || n > hi) errors.push(`${VITAL_LABEL[key]} looks mistyped: enter a number from ${lo} to ${hi}, or leave it blank.`);
    else vitals[key] = Math.round(n * 10) / 10;
  }
  const value = {
    complaints: longText(input.complaints, 2000), history: longText(input.history, 2000), examination: longText(input.examination, 2000),
    diagnosis: longText(input.diagnosis, 1000), advice: longText(input.advice, 2000), followUpDate: "", vitals
  };
  if (input.followUpDate) { if (isDate(input.followUpDate)) value.followUpDate = String(input.followUpDate); else errors.push("Enter the follow-up date as YYYY-MM-DD."); }
  if (!value.complaints && !value.diagnosis && !value.examination && !value.advice && !Object.keys(vitals).length) errors.push("Enter at least the complaints, examination, diagnosis, advice or a vital sign.");
  return { ok: !errors.length, errors, value };
}

export const MAX_RX_ITEMS = 20;
export function validatePrescriptionItems(items) {
  const errors = [], out = [];
  const list = Array.isArray(items) ? items : [];
  if (list.length > MAX_RX_ITEMS) errors.push(`A prescription can hold at most ${MAX_RX_ITEMS} medicines.`);
  list.slice(0, MAX_RX_ITEMS).forEach((raw, i) => {
    const name = text(raw?.name, 80);
    if (!name) return;                                                   // a blank row is dropped, never printed
    const whole = (v, max, label) => { if (v === undefined || v === null || v === "") return 0; const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > max) { errors.push(`Medicine ${i + 1}: ${label} must be a whole number from 0 to ${max}.`); return 0; } return n; };
    out.push({ name, strength: text(raw.strength, 30), form: text(raw.form, 20), dose: text(raw.dose, 40), frequency: text(raw.frequency, 30), route: text(raw.route, 20),
      durationDays: whole(raw.durationDays, 365, "days"), quantity: whole(raw.quantity, 9999, "quantity"), instruction: text(raw.instruction, 100), isSos: raw.isSos === true });
  });
  if (!out.length) errors.push("A prescription needs at least one medicine with a name.");
  return { ok: !errors.length, errors, items: out };
}


/* ---------- wards, beds and inpatient admission (HMS slice 3) ---------- */
export const BED_STATUS = Object.freeze({ AVAILABLE: "available", OCCUPIED: "occupied", BLOCKED: "blocked", CLEANING: "cleaning" });
export const BED_STATUSES = Object.freeze(Object.values(BED_STATUS));
export const ROOM_TYPES = ["general", "semi_private", "private", "icu", "isolation"];
export const WARD_GENDERS = ["any", "male", "female"];
export const ADMISSION_TYPES = ["planned", "emergency", "transfer-in"];
export const DISCHARGE_TYPES = [
  { value: "discharged", label: "Discharged" }, { value: "referred", label: "Referred to another hospital" },
  { value: "lama", label: "Left against medical advice" }, { value: "absconded", label: "Absconded" }, { value: "expired", label: "Expired" }
];

/** Occupancy is measured against beds that could be used: a ward with half its beds blocked for repair and the rest full is full, not 50%. */
export function countBeds(beds = []) {
  const count = status => beds.filter(b => b.status === status).length;
  const total = beds.length, occupied = count("occupied"), blocked = count("blocked"), usable = total - blocked;
  return { total, occupied, blocked, cleaning: count("cleaning"), available: count("available"), usable, occupancyPercent: usable > 0 ? Math.round(occupied / usable * 100) : 0 };
}

/** A bed's daily charge: the bed's own rate, else the room's, else the ward's. Unset (null) is not zero: zero is a real, free rate. */
export function bedCharge(bed, room, ward) {
  const set = v => v !== null && v !== undefined && v !== "";
  if (bed && set(bed.bedChargePerDay)) return Number(bed.bedChargePerDay) || 0;
  if (room && set(room.bedChargePerDay)) return Number(room.bedChargePerDay) || 0;
  return ward ? Number(ward.bedChargePerDay) || 0 : 0;
}

/** Days billed for a stay: the calendar days crossed, both ends counted, never fewer than one. Takes IST day keys (YYYY-MM-DD). */
export function stayDays(fromDay, toDay) {
  if (!isDate(fromDay)) return 1;
  return Math.max(1, daysBetween(fromDay, isDate(toDay) ? toDay : fromDay) + 1);
}

const rate = (v, label, errors, { nullable = false } = {}) => {
  if (v === undefined || v === null || v === "") return nullable ? null : 0;
  const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 1_000_000) { errors.push(`${label} must be a number from 0 to 10,00,000.`); return nullable ? null : 0; }
  return Math.round(n * 100) / 100;
};
export function validateWard(input = {}) {
  const errors = [], name = text(input.name, 60);
  if (name.length < 2) errors.push("Enter the ward's name.");
  const gender = String(input.gender || "any").toLowerCase();
  if (!WARD_GENDERS.includes(gender)) errors.push("Choose any, male or female for the ward.");
  const value = { name, code: text(input.code, 10).toUpperCase(), floor: text(input.floor, 20), gender, bedChargePerDay: rate(input.bedChargePerDay, "Bed charge", errors), nursingChargePerDay: rate(input.nursingChargePerDay, "Nursing charge", errors), active: input.active !== false };
  return { ok: !errors.length, errors, value };
}
export function validateRoom(input = {}) {
  const errors = [], name = text(input.name, 40), roomType = String(input.roomType || "general");
  if (!text(input.wardId, 60)) errors.push("A room belongs to a ward.");
  if (name.length < 1) errors.push("Enter the room's name or number.");
  if (!ROOM_TYPES.includes(roomType)) errors.push("Choose a valid room type.");
  const value = { wardId: text(input.wardId, 60), name, roomType, bedChargePerDay: rate(input.bedChargePerDay, "Room charge", errors, { nullable: true }), hasOxygen: input.hasOxygen === true, hasAc: input.hasAc === true, active: input.active !== false };
  return { ok: !errors.length, errors, value };
}
export function validateBed(input = {}) {
  const errors = [], bedNo = text(input.bedNo, 20);
  if (!bedNo) errors.push("Enter the bed number.");
  if (!text(input.wardId, 60)) errors.push("A bed belongs to a ward.");
  const value = { bedNo, wardId: text(input.wardId, 60), roomId: text(input.roomId, 60), bedChargePerDay: rate(input.bedChargePerDay, "Bed charge", errors, { nullable: true }), active: input.active !== false };
  return { ok: !errors.length, errors, value };
}
export function validateAdmission(input = {}) {
  const errors = [];
  for (const [key, label] of [["patientId", "patient"], ["bedId", "bed"], ["doctorId", "consultant"]]) if (!text(input[key], 60)) errors.push(`Choose the ${label}.`);
  const admissionType = String(input.admissionType || "planned");
  if (!ADMISSION_TYPES.includes(admissionType)) errors.push("Choose a valid admission type.");
  const phone = String(input.attendantPhone || "").replace(/\D/g, "").slice(-10);
  if (input.attendantPhone && phone.length !== 10) errors.push("Enter the attendant's 10-digit phone number, or leave it blank.");
  return { ok: !errors.length, errors, value: { patientId: text(input.patientId, 60), bedId: text(input.bedId, 60), doctorId: text(input.doctorId, 60), admissionType, attendantName: text(input.attendantName, 100), attendantPhone: phone, attendantRelation: text(input.attendantRelation, 40), patientCategory: text(input.patientCategory, 30) || "General", schemeName: text(input.schemeName, 60), schemeCardNumber: text(input.schemeCardNumber, 40) } };
}
export function validateDischarge(input = {}) {
  const errors = [], dischargeType = String(input.dischargeType || "discharged");
  if (!DISCHARGE_TYPES.some(t => t.value === dischargeType)) errors.push("Choose how the patient left.");
  const note = text(input.note, 300);
  if (dischargeType !== "discharged" && note.length < 3) errors.push("Enter a note for this kind of discharge (who was told, what was said).");
  return { ok: !errors.length, errors, value: { dischargeType, note } };
}
export function validateDischargeSummary(input = {}) {
  const errors = [];
  const f = k => longText(input[k], 3000);
  const value = { finalDiagnosis: longText(input.finalDiagnosis, 1000), course: f("course"), treatment: f("treatment"), conditionAtDischarge: longText(input.conditionAtDischarge, 500), advice: f("advice"), followUpDate: "" };
  if (input.followUpDate) { if (isDate(input.followUpDate)) value.followUpDate = String(input.followUpDate); else errors.push("Enter the follow-up date as YYYY-MM-DD."); }
  if (!value.finalDiagnosis && !value.course && !value.treatment && !value.advice) errors.push("Enter at least the final diagnosis, course, treatment or advice.");
  return { ok: !errors.length, errors, value };
}

/* ---------- inpatient billing (HMS slice 4) ----------
   All money is whole paise (integers), so sums never drift. A bill has no stored total: it is the sum of its charge lines
   and its receipts, so it cannot disagree with itself. A wrong charge is reversed by a negative line that keeps the reason;
   nothing is deleted. Tax is added on top of the rate and defaults to 0% (most clinical services are exempt; the accountant
   confirms the rate per tariff). */
export const CHARGE_TYPES = ["bed", "nursing", "consultation", "procedure", "ot", "investigation", "pharmacy", "consumable", "oxygen", "ambulance", "registration", "other"];
export const IPD_PAYMENT_MODES = ["cash", "card", "upi", "netbanking", "cheque", "scheme", "insurance"];
export const PAYMENT_KINDS = ["deposit", "payment", "refund"];
export const MAX_PAISE = 100_000_000_00;                    // ₹10 crore a line or receipt: a typing-error guard, not a business rule
const toPaiseLocal = rupees => Math.round(Number(rupees) * 100);
const paiseOf = (v, label, errors, { allowZero = true } = {}) => {
  const n = v === "" || v === null || v === undefined ? NaN : Number(v);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0) || toPaiseLocal(n) > MAX_PAISE) { errors.push(`${label} must be ${allowZero ? "zero or more" : "more than zero"} and not absurdly large.`); return 0; }
  return toPaiseLocal(n);
};

/** One line: quantity x rate, less the discount, then tax on what remains, rounded once at the end. */
export function chargeAmountPaise({ quantity = 1, ratePaise = 0, discountPaise = 0, gstPercent = 0 } = {}) {
  const gross = Math.round((Number(quantity) || 1) * (Number(ratePaise) || 0));
  const net = Math.max(0, gross - (Number(discountPaise) || 0));
  return net + Math.round(net * (Number(gstPercent) || 0) / 100);
}
/** A tariff's price for a room class. An absent class falls back to the base rate; an explicit zero is a real (free) price. */
export function rateForClass(tariff, roomClass = "") {
  if (!tariff) return 0;
  const v = (tariff.rateByClass || {})[roomClass];
  return v === undefined || v === null || v === "" ? Number(tariff.ratePaise) || 0 : Number(v) || 0;
}
/** The whole bill from its lines and receipts. Reversals are summed in (a negative line), so the evidence stays visible. */
export function summariseBill(items = [], receipts = []) {
  const sum = (rows, f) => rows.reduce((t, r) => t + (Number(r[f]) || 0), 0), kind = k => receipts.filter(r => r.kind === k);
  const gross = sum(items, "amountPaise"), deposits = sum(kind("deposit"), "amountPaise"), payments = sum(kind("payment"), "amountPaise"), refunds = sum(kind("refund"), "amountPaise");
  const received = deposits + payments - refunds, balance = gross - received, byType = {};
  for (const i of items) byType[i.chargeType] = (byType[i.chargeType] || 0) + (Number(i.amountPaise) || 0);
  // Split, never signed: "balance -2000" at a counter gets paid twice.
  return { gross, deposits, payments, refunds, received, balance: Math.max(0, balance), refundDue: Math.max(0, -balance), byType };
}

export function validateTariff(input = {}) {
  const errors = [], name = text(input.name, 100), chargeType = String(input.chargeType || "other");
  if (name.length < 2) errors.push("Enter the charge's name.");
  if (!CHARGE_TYPES.includes(chargeType)) errors.push("Choose a valid charge type.");
  const ratePaise = paiseOf(input.rate, "Rate", errors);
  const rateByClass = {};
  for (const [k, v] of Object.entries(input.rateByClass && typeof input.rateByClass === "object" ? input.rateByClass : {})) {
    if (!ROOM_TYPES.includes(k)) { errors.push(`"${text(k, 20)}" is not a room class.`); continue; }
    if (v !== "" && v !== null && v !== undefined) rateByClass[k] = paiseOf(v, `The ${k} rate`, errors);
  }
  const gst = Number(input.gstPercent || 0);
  if (![0, 5, 12, 18, 28].includes(gst)) errors.push("GST must be 0, 5, 12, 18 or 28%.");
  const department = String(input.department || "");
  if (!["", "lab", "radiology"].includes(department)) errors.push("Choose laboratory, radiology or neither.");
  else if (department && chargeType !== "investigation") errors.push("A laboratory or radiology test must have the charge type 'investigation'.");
  const value = { code: text(input.code, 20).toUpperCase(), name, chargeType, department, ratePaise, rateByClass, gstPercent: gst, active: input.active !== false };
  return { ok: !errors.length, errors, value };
}
export function validateChargeInput(input = {}) {
  const errors = [], quantity = Number(input.quantity ?? 1);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 10000) errors.push("Enter a quantity between 0 and 10,000.");
  const discountPaise = input.discount === undefined || input.discount === "" ? 0 : paiseOf(input.discount, "Discount", errors);
  const ratePaise = input.rate === undefined || input.rate === "" ? null : paiseOf(input.rate, "Rate", errors);
  const gstPercent = Number(input.gstPercent || 0);
  if (![0, 5, 12, 18, 28].includes(gstPercent)) errors.push("GST must be 0, 5, 12, 18 or 28%.");
  return { ok: !errors.length, errors, value: { tariffId: text(input.tariffId, 60), quantity: Math.round(quantity * 1000) / 1000, discountPaise, note: text(input.note, 200), name: text(input.name, 100), chargeType: String(input.chargeType || "other"), ratePaise, gstPercent, reason: text(input.reason, 200) } };
}
export function validatePayment(input = {}) {
  const errors = [], kind = String(input.kind || "deposit"), mode = String(input.mode || "cash");
  if (!PAYMENT_KINDS.includes(kind)) errors.push("Choose deposit, payment or refund.");
  if (!IPD_PAYMENT_MODES.includes(mode)) errors.push("Choose how it was paid.");
  const amountPaise = paiseOf(input.amount, "The amount", errors, { allowZero: false });
  const reference = text(input.reference, 60), note = text(input.note, 200);
  if (["card", "upi", "netbanking", "cheque", "scheme", "insurance"].includes(mode) && !reference) errors.push("Enter the reference number (transaction, cheque, claim or authorisation) for this mode.");
  if (kind === "refund" && note.length < 3) errors.push("Enter the reason for the refund.");
  return { ok: !errors.length, errors, value: { kind, mode, amountPaise, reference, note } };
}

/* ---------- pharmacy stock (HMS slice 5) ----------
   Stock is whole units in batches. A drug expires at the END of its stated month ("EXP 03/2026" is usable to 31 March), an
   expired batch is never dispensed whatever the shortfall, stock goes out first-expiry-first-out, and a short allocation is
   refused rather than half-filled. Dates are IST day keys (YYYY-MM-DD). Nothing here chooses, substitutes or doses a drug. */
export const DRUG_FORMS = ["tablet", "capsule", "syrup", "injection", "infusion", "ointment", "drops", "inhaler", "suppository", "consumable"];
export const STOCK_WARN_DAYS = 90;
/** "2026-03" or "2026-03-17" to "2026-03"; anything else to "". */
export function expiryMonth(value) {
  const m = String(value ?? "").trim().match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (!m || +m[2] < 1 || +m[2] > 12) return "";
  if (m[3] && !isDate(`${m[1]}-${m[2]}-${m[3]}`)) return "";
  return `${m[1]}-${m[2]}`;
}
const lastDayOf = month => { const [y, mo] = month.split("-").map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };
/** "expired" after the last day of the month, "expiring" within warnDays of it, "ok", or "unknown" when undated. */
export function expiryState(month, today, warnDays = STOCK_WARN_DAYS) {
  const m = expiryMonth(month); if (!m) return "unknown";
  const left = daysBetween(today, lastDayOf(m));
  return left < 0 ? "expired" : left <= warnDays ? "expiring" : "ok";
}
/** Choose batches first-expiry-first-out. Expired and empty batches are never chosen; undated stock sorts last. */
export function allocateFefo(batches = [], quantity, today) {
  const want = Math.max(0, Math.floor(Number(quantity) || 0));
  const usable = batches.filter(b => (Number(b.quantity) || 0) > 0 && expiryState(b.expiryMonth, today) !== "expired")
    .sort((a, b) => (a.expiryMonth || "9999-99").localeCompare(b.expiryMonth || "9999-99") || String(a.batchNo).localeCompare(String(b.batchNo)));
  const picks = []; let remaining = want;
  for (const b of usable) { if (remaining <= 0) break; const take = Math.min(remaining, Number(b.quantity) || 0); if (take > 0) { picks.push({ batchId: b.id, batchNo: b.batchNo, take, ratePaise: Number(b.ratePaise) || 0, expiryMonth: b.expiryMonth || "" }); remaining -= take; } }
  return { picks, allocated: want - remaining, shortBy: remaining, complete: want > 0 && remaining === 0 };
}
export const usableStock = (batches = [], today) => batches.filter(b => expiryState(b.expiryMonth, today) !== "expired").reduce((t, b) => t + (Number(b.quantity) || 0), 0);
export const expiredStock = (batches = [], today) => batches.filter(b => expiryState(b.expiryMonth, today) === "expired").reduce((t, b) => t + (Number(b.quantity) || 0), 0);
/** Reorder against USABLE stock: 500 expired tablets and 10 good ones needs reordering. */
export const needsReorder = (drug, batches = [], today) => (Number(drug?.reorderLevel) || 0) > 0 && usableStock(batches, today) <= Number(drug.reorderLevel);

const wholeUnits = (v, label, errors, { min = 1, max = 1_000_000 } = {}) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) { errors.push(`${label} must be a whole number from ${min} to ${max.toLocaleString("en-IN")}.`); return 0; } return n; };
export function validateDrug(input = {}) {
  const errors = [], name = text(input.name, 100), form = String(input.form || "tablet");
  if (name.length < 2) errors.push("Enter the drug's name.");
  if (!DRUG_FORMS.includes(form)) errors.push("Choose a valid form.");
  const reorderLevel = input.reorderLevel === undefined || input.reorderLevel === "" ? 0 : wholeUnits(input.reorderLevel, "The reorder level", errors, { min: 0 });
  const gst = Number(input.gstPercent || 0); if (![0, 5, 12, 18, 28].includes(gst)) errors.push("GST must be 0, 5, 12, 18 or 28%.");
  const value = { code: text(input.code, 20).toUpperCase(), name, genericName: text(input.genericName, 100), form, strength: text(input.strength, 30), unit: text(input.unit, 20), manufacturer: text(input.manufacturer, 80), hsn: text(input.hsn, 10), gstPercent: gst, reorderLevel, isScheduleH: input.isScheduleH === true, isNarcotic: input.isNarcotic === true, active: input.active !== false };
  return { ok: !errors.length, errors, value };
}
export function validateBatchReceipt(input = {}, today) {
  const errors = [], batchNo = text(input.batchNo, 30).toUpperCase(), month = expiryMonth(input.expiry);
  if (!text(input.drugId, 60)) errors.push("Choose the drug.");
  if (!batchNo) errors.push("Enter the batch number.");
  if (!month) errors.push("Enter the expiry as YYYY-MM (for example 2027-03). Stock that cannot be dated cannot be dispensed.");
  else if (today && expiryState(month, today) === "expired") errors.push("This batch has already expired and cannot be received into stock.");
  const quantity = wholeUnits(input.quantity, "The quantity", errors);
  const costPaise = input.costRate === undefined || input.costRate === "" ? 0 : paiseOf(input.costRate, "The cost rate", errors);
  const ratePaise = paiseOf(input.rate, "The selling rate per unit", errors, { allowZero: false });
  const mrpPaise = input.mrp === undefined || input.mrp === "" ? 0 : paiseOf(input.mrp, "The MRP", errors);
  if (mrpPaise && ratePaise > mrpPaise) errors.push("The selling rate is above the MRP.");
  return { ok: !errors.length, errors, value: { drugId: text(input.drugId, 60), batchNo, expiryMonth: month, quantity, costPaise, ratePaise, mrpPaise, supplier: text(input.supplier, 80), invoiceNo: text(input.invoiceNo, 40) } };
}
export function validateDispense(input = {}) {
  const errors = [], quantity = wholeUnits(input.quantity, "The quantity", errors, { max: 10_000 });
  if (!text(input.drugId, 60)) errors.push("Choose the drug.");
  const admissionId = text(input.admissionId, 60), prescriptionId = text(input.prescriptionId, 60);
  if (!admissionId && !prescriptionId) errors.push("A dispense belongs to an admitted patient or to an issued prescription.");
  if (admissionId && prescriptionId) errors.push("Choose either the admission or the prescription, not both.");
  return { ok: !errors.length, errors, value: { drugId: text(input.drugId, 60), quantity, admissionId, prescriptionId, orderNote: text(input.orderNote, 200) } };
}


/* ---------- laboratory and radiology orders (HMS slice 6) ----------
   A hospital-side record of an order, who did it, and what the person who did it typed. Results are typed by people:
   nothing here calculates, flags, compares with a range or interprets a value. Sending a sample to an outside laboratory
   records that the patient agreed and which laboratory; no patient data is transferred to another business by software. */
export const INVESTIGATION_DEPARTMENTS = ["lab", "radiology"];
export const INVESTIGATION_STATUS = ["ordered", "in_progress", "reported", "cancelled"];
export const MAX_RESULT_ROWS = 60;
export function validateInvestigationOrder(input = {}) {
  const errors = [], priority = String(input.priority || "routine");
  if (!text(input.tariffId, 60)) errors.push("Choose the test from the price list.");
  if (!["routine", "urgent"].includes(priority)) errors.push("Choose routine or urgent.");
  return { ok: !errors.length, errors, value: { tariffId: text(input.tariffId, 60), priority, clinicalNote: longText(input.clinicalNote, 500) } };
}
export function validateResult(input = {}, department = "lab") {
  const errors = [], rows = [];
  const list = Array.isArray(input.rows) ? input.rows : [];
  if (list.length > MAX_RESULT_ROWS) errors.push(`A result can have at most ${MAX_RESULT_ROWS} lines.`);
  for (const r of list.slice(0, MAX_RESULT_ROWS)) {
    const parameter = text(r?.parameter, 80), value = text(r?.value, 80);
    if (!parameter && !value) continue;
    if (!parameter || !value) { errors.push("Each result line needs both the test name and its value."); break; }
    rows.push({ parameter, value, unit: text(r?.unit, 20), referenceRange: text(r?.referenceRange, 60) });
  }
  const value = { rows, findings: longText(input.findings, 4000), impression: longText(input.impression, 1500), note: longText(input.note, 500) };
  if (department === "radiology" && !value.findings && !value.impression) errors.push("Enter the findings or the impression.");
  if (department !== "radiology" && !rows.length) errors.push("Enter at least one result line.");
  return { ok: !errors.length, errors, value };
}
export function validateSendOut(input = {}) {
  const errors = [], labName = text(input.labName, 100);
  if (labName.length < 2) errors.push("Enter the name of the outside laboratory.");
  if (input.consent !== true) errors.push("Confirm that the patient (or guardian) has agreed to the sample and the details needed for the test being shared with that laboratory.");
  return { ok: !errors.length, errors, value: { labName } };
}

/* ---------- nursing, emergency and operation theatre (HMS slice 7) ----------
   Everything here is typed by a person. Observations are stored as entered: no value is flagged, scored, compared with a
   range or turned into an alert. Triage levels are chosen by a nurse or doctor; the software never decides one. */
export const TRIAGE_LEVELS = Object.freeze({ 1: "Immediate", 2: "Very urgent", 3: "Urgent", 4: "Standard", 5: "Non-urgent" });
export const ER_STATUS = ["waiting", "in_treatment", "admitted", "discharged", "referred", "lama", "expired"];
export const ER_CLOSED = ["admitted", "discharged", "referred", "lama", "expired"];
export const ARRIVAL_MODES = ["walk_in", "ambulance", "police", "referred"];
export const OT_STATUS = ["scheduled", "in_progress", "completed", "cancelled"];
export const MAX_NOTE = 2000;
const numberOrBlank = (v, min, max, label, errors, dp = 1) => {
  if (v === "" || v === null || v === undefined) return "";
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) { errors.push(`${label} must be a number between ${min} and ${max}.`); return ""; }
  return Number(n.toFixed(dp));
};
/** A set of observations, as entered. At least one value or a note is needed. The ranges only catch typing slips (a misplaced decimal); they are not clinical limits. */
export function validateObservation(input = {}) {
  const errors = [];
  const value = {
    temperatureC: numberOrBlank(input.temperatureC, 25, 45, "Temperature (°C)", errors),
    pulse: numberOrBlank(input.pulse, 0, 300, "Pulse", errors, 0),
    systolic: numberOrBlank(input.systolic, 0, 350, "Systolic BP", errors, 0),
    diastolic: numberOrBlank(input.diastolic, 0, 250, "Diastolic BP", errors, 0),
    respiratoryRate: numberOrBlank(input.respiratoryRate, 0, 100, "Respiratory rate", errors, 0),
    spo2: numberOrBlank(input.spo2, 0, 100, "SpO2 (%)", errors, 0),
    weightKg: numberOrBlank(input.weightKg, 0, 500, "Weight (kg)", errors),
    painScore: numberOrBlank(input.painScore, 0, 10, "Pain score", errors, 0),
    intakeMl: numberOrBlank(input.intakeMl, 0, 20000, "Intake (ml)", errors, 0),
    outputMl: numberOrBlank(input.outputMl, 0, 20000, "Output (ml)", errors, 0),
    note: longText(input.note, MAX_NOTE)
  };
  if ((value.systolic === "") !== (value.diastolic === "")) errors.push("Enter both blood pressure values, or neither.");
  if (value.systolic !== "" && value.diastolic !== "" && value.diastolic > value.systolic) errors.push("Diastolic BP cannot be higher than systolic BP.");
  const any = Object.entries(value).some(([k, v]) => k !== "note" ? v !== "" : v.length > 0);
  if (!any) errors.push("Enter at least one observation or a note.");
  return { ok: !errors.length, errors, value };
}
export function validateEmergencyCase(input = {}) {
  const errors = [], triage = input.triage === "" || input.triage == null ? 0 : Number(input.triage), mode = String(input.arrivalMode || "walk_in");
  const name = text(input.name, 100), patientId = text(input.patientId, 60);
  if (!patientId && name.length < 2) errors.push("Enter the patient's name, or 'Unknown' with a short description, if the patient is not registered.");
  if (!text(input.complaint, 300)) errors.push("Enter the presenting complaint.");
  if (triage && !TRIAGE_LEVELS[triage]) errors.push("Choose a triage level from 1 to 5.");
  if (!ARRIVAL_MODES.includes(mode)) errors.push("Choose how the patient arrived.");
  const age = text(input.age, 10), gender = ["male", "female", "other", ""].includes(input.gender || "") ? input.gender || "" : null;
  if (gender === null) errors.push("Choose male, female or other.");
  return { ok: !errors.length, errors, value: { patientId, name, age, gender: gender || "", phone: text(input.phone, 15), complaint: text(input.complaint, 300), triage, arrivalMode: mode, broughtBy: text(input.broughtBy, 100), isMedicoLegal: input.isMedicoLegal === true } };
}
export function validateEmergencyClose(input = {}) {
  const errors = [], to = String(input.status || "");
  if (!ER_CLOSED.includes(to)) errors.push("Choose how the visit ended.");
  const note = longText(input.note, 1000);
  if (["lama", "referred", "expired"].includes(to) && note.length < 3) errors.push("Enter a short note for this outcome.");
  return { ok: !errors.length, errors, value: { status: to, note } };
}
export function validateOtBooking(input = {}) {
  const errors = [], day = String(input.day || ""), time = String(input.time || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) errors.push("Choose the operation date.");
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) errors.push("Enter the time as HH:MM.");
  if (!text(input.procedure, 200)) errors.push("Enter the procedure.");
  if (!text(input.theatre, 60)) errors.push("Enter the theatre name or number.");
  return { ok: !errors.length, errors, value: { admissionId: text(input.admissionId, 60), doctorId: text(input.doctorId, 60), procedure: text(input.procedure, 200), theatre: text(input.theatre, 60), day, time, anaesthesia: text(input.anaesthesia, 60), teamNote: longText(input.teamNote, 500) } };
}
export function validateOtRecord(input = {}) {
  const errors = [], value = { preOpNote: longText(input.preOpNote, MAX_NOTE), operativeNote: longText(input.operativeNote, 4000), postOpNote: longText(input.postOpNote, MAX_NOTE), consentTaken: input.consentTaken === true };
  if (!value.operativeNote && !value.preOpNote && !value.postOpNote) errors.push("Enter at least one note.");
  return { ok: !errors.length, errors, value };
}

/* ---------- hospital profile and first-run setup (HMS slice 10) ---------- */
export const ESTABLISHMENT_TYPES = ["clinic", "polyclinic", "nursing_home", "hospital"];
/**
 * The establishment's own details, printed on its documents. The registration number and authority are typed as the
 * hospital states them: this software does not check them against any register and does not certify the hospital.
 * A GSTIN is optional, but one that is entered must have a correct check character.
 */
export function validateHospitalProfile(input = {}, { isGstin = null } = {}) {
  const errors = [], type = String(input.establishmentType || "");
  if (!ESTABLISHMENT_TYPES.includes(type)) errors.push("Choose clinic, polyclinic, nursing home or hospital.");
  const registrationNumber = text(input.registrationNumber, 60);
  if (registrationNumber.length < 3) errors.push("Enter the registration number the hospital holds (for example under the state clinical establishments rules).");
  const authority = text(input.registrationAuthority, 100);
  const gstin = String(input.gstin || "").trim().toUpperCase();
  if (gstin && isGstin && !isGstin(gstin)) errors.push("That GSTIN is not valid. Check it, or leave it blank.");
  const beds = input.declaredBeds === "" || input.declaredBeds == null ? 0 : Number(input.declaredBeds);
  if (!Number.isInteger(beds) || beds < 0 || beds > 5000) errors.push("Enter the number of beds as a whole number, or leave it blank.");
  const phone = String(input.contactPhone || "").replace(/\D/g, "");
  if (phone && !/^[6-9]\d{9}$/.test(phone.slice(-10))) errors.push("Enter a valid 10-digit contact mobile number, or leave it blank.");
  return { ok: !errors.length, errors, value: { establishmentType: type, registrationNumber, registrationAuthority: authority, gstin, declaredBeds: beds, contactName: text(input.contactName, 100), contactPhone: phone ? phone.slice(-10) : "", emergencyPhone: String(input.emergencyPhone || "").replace(/\D/g, "").slice(-12), printFooter: text(input.printFooter, 200) } };
}
/** Which first-run steps are done. `counts` come from the server; required steps decide `ready`. */
export function setupSteps({ profile = false, doctors = 0, beds = 0, team = 0, tariffs = 0, drugs = 0 } = {}) {
  const steps = [
    { key: "profile", label: "Hospital details", required: true, done: Boolean(profile), hint: "Registration number, type and contact, printed on receipts and reports." },
    { key: "doctors", label: "Add a doctor with a fee", required: true, done: doctors > 0, hint: "Needed before any OPD visit can be booked. Doctors tab." },
    { key: "beds", label: "Set up wards and beds", required: false, done: beds > 0, hint: "Needed only if you admit inpatients. Beds & IPD tab." },
    { key: "team", label: "Give your staff their own logins", required: false, done: team > 0, hint: "Each person signs in with a hospital role. Team tab." },
    { key: "tariffs", label: "Enter the price list", required: false, done: tariffs > 0, hint: "Procedures, investigations and services billed to inpatients. Beds & IPD tab." },
    { key: "drugs", label: "Add medicines to the pharmacy", required: false, done: drugs > 0, hint: "Only if you run an in-house pharmacy. Pharmacy tab." }
  ];
  return { steps, ready: steps.filter(s => s.required).every(s => s.done), done: steps.filter(s => s.done).length, total: steps.length };
}

/* ---------- staff, attendance and reports (HMS slice 8) ---------- */
export const ATTENDANCE_STATUS = ["present", "absent", "leave", "half_day"];
export const STAFF_DEPARTMENTS = ["administration", "nursing", "medical", "laboratory", "radiology", "pharmacy", "accounts", "reception", "housekeeping", "security", "other"];
export const MAX_REPORT_DAYS = 93;
export function validateStaff(input = {}) {
  const errors = [], name = text(input.name, 100), department = String(input.department || "other");
  if (name.length < 2) errors.push("Enter the staff member's name.");
  if (!STAFF_DEPARTMENTS.includes(department)) errors.push("Choose a department.");
  const phone = String(input.phone || "").replace(/\D/g, "");
  if (phone && !/^[6-9]\d{9}$/.test(phone.slice(-10))) errors.push("Enter a valid 10-digit mobile number, or leave it blank.");
  const joinDay = String(input.joinDay || "");
  if (joinDay && !/^\d{4}-\d{2}-\d{2}$/.test(joinDay)) errors.push("Enter the joining date.");
  return { ok: !errors.length, errors, value: { name, designation: text(input.designation, 80), department, qualification: text(input.qualification, 120), registrationBody: text(input.registrationBody, 80), registrationNumber: text(input.registrationNumber, 40), phone: phone ? phone.slice(-10) : "", joinDay, note: text(input.note, 200), active: input.active !== false } };
}
export function validateAttendance(input = {}, today = "") {
  const errors = [], day = String(input.day || ""), marks = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) errors.push("Choose the day.");
  else if (today && day > today) errors.push("Attendance cannot be marked for a future day.");
  const list = Array.isArray(input.marks) ? input.marks : [];
  if (!list.length) errors.push("Mark at least one person.");
  if (list.length > 500) errors.push("Too many entries in one save.");
  const seen = new Set();
  for (const m of list.slice(0, 500)) {
    const staffId = text(m?.staffId, 60), status = String(m?.status || "");
    if (!staffId || !ATTENDANCE_STATUS.includes(status)) { errors.push("Each entry needs a person and present, absent, leave or half day."); break; }
    if (seen.has(staffId)) { errors.push("A person appears twice."); break; }
    seen.add(staffId); marks.push({ staffId, status, note: text(m?.note, 100) });
  }
  return { ok: !errors.length, errors, value: { day, marks } };
}
export function validateReportRange(input = {}) {
  const errors = [], from = String(input.from || ""), to = String(input.to || "");
  const ok = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
  if (!ok(from) || !ok(to)) errors.push("Choose the start and end dates.");
  else if (to < from) errors.push("The end date is before the start date.");
  else if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1 > MAX_REPORT_DAYS) errors.push(`A report can cover at most ${MAX_REPORT_DAYS} days.`);
  return { ok: !errors.length, errors, value: { from, to } };
}
export function eachDay(from, to) {
  const days = []; for (let t = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); t <= end; t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}
const inr = rupees => Math.round((Number(rupees) || 0) * 100);
/**
 * One row per day plus totals, from records already fetched for the range. Money is whole paise. Void receipts and cancelled
 * orders are left out of collections; refunds are subtracted; nothing is estimated or projected.
 */
export function summariseReport({ visits = [], bills = [], payments = [], admissions = [], dispenses = [], investigations = [], emergency = [], ot = [] } = {}, from, to) {
  const rows = new Map(eachDay(from, to).map(day => [day, { day, opdVisits: 0, opdCollectedPaise: 0, admissions: 0, discharges: 0, ipdReceivedPaise: 0, ipdRefundedPaise: 0, pharmacyPaise: 0, labOrders: 0, radiologyOrders: 0, emergencyCases: 0, operations: 0 }]));
  const bump = (day, key, by = 1) => { const r = rows.get(day); if (r) r[key] += by; };
  for (const v of visits) if (!["cancelled"].includes(v.status)) bump(v.date, "opdVisits");
  for (const b of bills) if (b.status !== "void") bump(b.date, "opdCollectedPaise", inr(b.total));
  for (const a of admissions) { bump(a.admittedDay, "admissions"); if (a.dischargedDay) bump(a.dischargedDay, "discharges"); }
  for (const p of payments) bump(p.date, p.kind === "refund" ? "ipdRefundedPaise" : "ipdReceivedPaise", Number(p.amountPaise) || 0);
  for (const d of dispenses) bump(d.day, "pharmacyPaise", Number(d.amountPaise) || 0);
  for (const i of investigations) if (i.status !== "cancelled") bump(i.orderedDay, i.department === "radiology" ? "radiologyOrders" : "labOrders");
  for (const e of emergency) bump(e.arrivedDay, "emergencyCases");
  for (const o of ot) if (o.status !== "cancelled") bump(o.day, "operations");
  const days = [...rows.values()], sum = key => days.reduce((n, r) => n + r[key], 0);
  const totals = { day: "Total", ...Object.fromEntries(Object.keys(days[0] || {}).filter(k => k !== "day").map(k => [k, sum(k)])) };
  totals.ipdNetPaise = totals.ipdReceivedPaise - totals.ipdRefundedPaise;
  const byMode = {}; for (const b of bills) if (b.status !== "void" && rows.has(b.date)) { const m = b.payment?.mode || "other"; byMode[m] = (byMode[m] || 0) + inr(b.total); }
  for (const p of payments) if (rows.has(p.date)) { const m = p.mode || "other"; byMode[m] = (byMode[m] || 0) + (p.kind === "refund" ? -1 : 1) * (Number(p.amountPaise) || 0); }
  const triage = {}; for (const e of emergency) if (rows.has(e.arrivedDay)) triage[e.triage || 0] = (triage[e.triage || 0] || 0) + 1;
  return { from, to, days, totals, collectionsByMode: byMode, emergencyByTriage: triage };
}
/** CSV safe to open in a spreadsheet: a cell that starts with = + - @ is prefixed so it is shown as text, not run as a formula. */
export function toCsv(columns, rows) {
  const cell = v => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [columns.map(c => cell(c.label)).join(","), ...rows.map(r => columns.map(c => cell(typeof c.value === "function" ? c.value(r) : r[c.key])).join(","))].join("\r\n") + "\r\n";
}
