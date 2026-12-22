/* =========================================================
   GYM API  (/api/gym/:businessId)

     POST /plans                     membership plans (manager+)
     POST /members                   register / edit a member (member code issued here)
     POST /memberships               sell or renew a plan: invoice + new end date
     POST /checkins                  front-desk check-in; refused when not covered
     POST /members/:id/freeze        pause a membership (extends the end date)
     POST /members/:id/unfreeze
     POST /sales/:id/void           reverse the member's latest sale

   Membership dates, prices, GST and totals are computed here from the
   database; the browser only says which member, which plan and how paid.
   A member can check in once per day: the check-in document id is
   `<memberId>_<date>`, so a repeat scan finds the existing record.
========================================================= */
import express from "express";
import { resolveAccess, clean } from "./access.js";
import { can } from "../public/js/rbac.js";
import { normalizeBusinessType } from "../public/js/business-types.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  PAYMENT_MODES, CASHIER_MAX_DISCOUNT_PERCENT, todayIST, financialYear, invoiceNumber, computeBill,
  validatePlan, validateMember, addDays, daysBetween, planEnd, renewalStart, memberStatus, checkInDecision, memberCode, isDate, MAX_FREEZE_DAYS
} from "../public/js/gym-core.js";

const col = (id, name) => `restaurants/${id}/${name}`;
const fail = (status, error, extra) => Object.assign(new Error(error), { status, extra });
const nowHHMM = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(11, 16);
const summary = (id, m) => ({ id, memberCode: m.memberCode, name: m.name, planName: m.planName || "", endDate: m.endDate || "", status: m.status });

export function createGymRouter({ getFirestore, FieldValue, verifyUser, limiter }) {
  const router = express.Router({ mergeParams: true });

  async function audit(db, businessId, action, req, role, details = {}) {
    try {
      await db.collection("auditLogs").add({ restaurantId: businessId, action, performedBy: req.user.email || req.user.uid, performedByUid: req.user.uid, role, source: "gym-api", details, createdAt: FieldValue.serverTimestamp() });
    } catch (error) { console.warn("gym audit log failed:", error.message); }
  }
  const guard = permission => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access || normalizeBusinessType(access.business.businessType) !== "gym") return res.status(404).json({ success: false, error: "Gym not found." });
      if (!can(access.role, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      if (isLegacyLocked(access.business)) return res.status(402).json({ success: false, error: "This gym's subscription is not active. Renew it to continue." });
      req.ctx = { db, ...access };
      next();
    } catch (error) {
      console.error("gym guard failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify access." });
    }
  };
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message, ...(error.extra || {}) });
      console.error("gym route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };

  /* ---------- plans ---------- */
  router.post("/plans", limiter, verifyUser, guard("gym.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validatePlan(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = clean(req.body.id, 60), now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, "gym_plans")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Plan not found.");
      await ref.set({ ...checked.value, updatedAt: now }, { merge: true });      // existing memberships keep the terms they were sold on
      await audit(db, businessId, "plan_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "gym_plans")).doc();
    await ref.set({ ...checked.value, createdAt: now, updatedAt: now });
    await audit(db, businessId, "plan_created", req, role, { id: ref.id, name: checked.value.name });
    res.status(201).json({ success: true, id: ref.id });
  }));

  /* ---------- members ---------- */
  router.post("/members", limiter, verifyUser, guard("gym.sell"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const checked = validateMember(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const value = checked.value;
    if (!can(role, "gym.manage")) delete value.status;                       // only managers switch accounts on and off
    const id = clean(req.body.id, 60);
    const same = await db.collection(col(businessId, "gym_members")).where("phone", "==", value.phone).get();
    if (same.docs.some(d => d.id !== id)) throw fail(409, "A member with this phone number already exists.");
    const now = FieldValue.serverTimestamp();
    if (id) {
      const ref = db.doc(`${col(businessId, "gym_members")}/${id}`);
      if (!(await ref.get()).exists) throw fail(404, "Member not found.");
      await ref.set({ ...value, updatedAt: now }, { merge: true });          // plan and dates are only changed by memberships
      await audit(db, businessId, "member_updated", req, role, { id });
      return res.json({ success: true, id });
    }
    const ref = db.collection(col(businessId, "gym_members")).doc();
    const counterRef = db.doc(`${col(businessId, "counters")}/gym-member-code`);
    let code = "";
    await db.runTransaction(async tx => {
      const counter = await tx.get(counterRef);
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1;
      code = memberCode(sequence);
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      tx.set(ref, { ...value, status: value.status || "active", memberCode: code, planId: "", planName: "", startDate: "", endDate: "", frozenFrom: "", frozenUntil: "", lastSaleId: "", joinedOn: todayIST(), createdAt: now, updatedAt: now, createdBy: req.user.uid });
    });
    await audit(db, businessId, "member_created", req, role, { id: ref.id, memberCode: code });
    res.status(201).json({ success: true, id: ref.id, memberCode: code });
  }));

  /* ---------- sell / renew ---------- */
  router.post("/memberships", limiter, verifyUser, guard("gym.sell"), run(async (req, res) => {
    const { db, businessId, role, business } = req.ctx;
    const today = todayIST(), body = req.body || {};
    const memberId = clean(body.memberId, 60), planId = clean(body.planId, 60);
    const discountPercent = Number(body.discountPercent || 0);
    if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) throw fail(400, "Discount must be between 0 and 100%.");
    if (role === "cashier" && discountPercent > CASHIER_MAX_DISCOUNT_PERCENT) throw fail(403, `Discounts above ${CASHIER_MAX_DISCOUNT_PERCENT}% need a manager or the owner.`);
    const mode = String(body.payment?.mode || "cash").toLowerCase();
    if (!PAYMENT_MODES.includes(mode)) throw fail(400, "Choose a valid payment mode.");
    const requested = body.startDate ? String(body.startDate) : "";
    if (requested && !isDate(requested)) throw fail(400, "Enter the start date as YYYY-MM-DD.");
    if (requested && daysBetween(today, requested) > 60) throw fail(400, "A membership cannot be scheduled more than 60 days ahead.");

    const saleRef = db.collection(col(businessId, "gym_sales")).doc();
    const fy = financialYear(today);
    const counterRef = db.doc(`${col(businessId, "counters")}/gym-invoice-${fy}`);
    const prefix = clean(business.gymInvoicePrefix, 6).toUpperCase().replace(/[^A-Z0-9]/g, "") || "GM";
    let sale;
    await db.runTransaction(async tx => {
      const memberRef = db.doc(`${col(businessId, "gym_members")}/${memberId}`);
      const [memberSnap, planSnap, counter] = [await tx.get(memberRef), await tx.get(db.doc(`${col(businessId, "gym_plans")}/${planId}`)), await tx.get(counterRef)];
      if (!memberSnap.exists) throw fail(400, "Member not found.");
      const member = memberSnap.data();
      if (member.status === "inactive") throw fail(409, "This member account is switched off.");
      if (!planSnap.exists || planSnap.data().active === false) throw fail(400, "Choose a plan that is currently offered.");
      const plan = planSnap.data();
      const sequence = Number(counter.exists ? counter.data().next : 1) || 1;

      const start = renewalStart(member, today, requested);
      const end = planEnd(start, plan.durationDays);
      const extending = Boolean(member.endDate && member.endDate >= today);
      const bill = computeBill([{ mrp: Number(plan.price), qty: 1, gstPercent: Number(plan.gstPercent), discountPercent }], { billDiscountPercent: 0 });
      const now = FieldValue.serverTimestamp();
      tx.set(counterRef, { next: sequence + 1, updatedAt: now }, { merge: true });
      const line = bill.lines[0];
      sale = {
        invoiceNo: invoiceNumber(prefix, fy, sequence), date: today, status: "paid", kind: extending ? "renewal" : "new",
        memberId, memberCode: member.memberCode, memberName: member.name, phone: member.phone,
        planId, planName: plan.name, durationDays: plan.durationDays, startDate: start, endDate: end,
        line: { name: `${plan.name} (${start} to ${end})`, hsn: plan.hsn || "", price: Number(plan.price), gstPercent: Number(plan.gstPercent), discountPercent, discount: line.discount, net: line.net, taxable: line.taxable, cgst: line.cgst, sgst: line.sgst },
        totals: bill.totals,
        prev: { planId: member.planId || "", planName: member.planName || "", startDate: member.startDate || "", endDate: member.endDate || "", lastSaleId: member.lastSaleId || "" },
        payment: { mode, amount: bill.totals.total, status: mode === "credit" ? "due" : "received" },
        gstin: clean(business.gstNumber || business.gstin, 15), gymName: business.restaurantName || business.name || "",
        createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: now
      };
      tx.set(saleRef, sale);
      tx.update(memberRef, { planId, planName: plan.name, startDate: extending ? member.startDate || start : start, endDate: end, lastSaleId: saleRef.id, updatedAt: now });
    });
    await audit(db, businessId, "membership_sold", req, role, { id: saleRef.id, invoiceNo: sale.invoiceNo, memberId, total: sale.totals.total });
    res.status(201).json({ success: true, id: saleRef.id, sale: { ...sale, createdAt: undefined } });
  }));

  /* ---------- check-in ---------- */
  router.post("/checkins", limiter, verifyUser, guard("gym.checkin"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST();
    const members = db.collection(col(businessId, "gym_members"));
    let memberId = clean(req.body?.memberId, 60);
    if (!memberId) {
      const code = clean(req.body?.code, 20).toUpperCase(), phone = String(req.body?.phone || "").replace(/\D/g, "").slice(-10);
      if (!code && phone.length !== 10) throw fail(400, "Enter the member code or the 10-digit phone number.");
      const found = await (code ? members.where("memberCode", "==", code) : members.where("phone", "==", phone)).get();
      if (found.empty) throw fail(404, "No member found.");
      memberId = found.docs[0].id;
    }
    const checkinRef = db.doc(`${col(businessId, "gym_checkins")}/${memberId}_${today}`);
    let result;
    await db.runTransaction(async tx => {
      const memberSnap = await tx.get(db.doc(`${col(businessId, "gym_members")}/${memberId}`));
      if (!memberSnap.exists) throw fail(404, "No member found.");
      const member = memberSnap.data();
      const existing = await tx.get(checkinRef);
      const decision = checkInDecision(member, today);
      if (!decision.ok) throw fail(409, decision.reason, { denied: true, status: decision.status, member: summary(memberId, member) });
      if (existing.exists) { result = { already: true, decision, member }; return; }
      tx.set(checkinRef, { memberId, memberCode: member.memberCode, memberName: member.name, date: today, time: nowHHMM(), planName: member.planName, daysLeft: decision.daysLeft, status: decision.status, createdBy: req.user.uid, createdAt: FieldValue.serverTimestamp() });
      result = { already: false, decision, member };
    });
    if (!result.already) await audit(db, businessId, "member_checked_in", req, role, { memberId });
    res.status(result.already ? 200 : 201).json({ success: true, alreadyCheckedIn: result.already, status: result.decision.status, daysLeft: result.decision.daysLeft, member: summary(memberId, result.member) });
  }));

  /* ---------- freeze ---------- */
  router.post("/members/:id/freeze", limiter, verifyUser, guard("gym.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST(), days = Number(req.body?.days), reason = clean(req.body?.reason, 200);
    if (!Number.isInteger(days) || days < 1 || days > MAX_FREEZE_DAYS) throw fail(400, `Freeze for a whole number of days from 1 to ${MAX_FREEZE_DAYS}.`);
    if (reason.length < 3) throw fail(400, "Enter the reason for the freeze.");
    const ref = db.doc(`${col(businessId, "gym_members")}/${clean(req.params.id, 60)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Member not found.");
      const m = snap.data(), status = memberStatus(m, today);
      if (!["active", "expiring"].includes(status)) throw fail(409, `A member whose membership is ${status.replace("-", " ")} cannot be frozen.`);
      tx.update(ref, { frozenFrom: today, frozenUntil: addDays(today, days - 1), endDate: addDays(m.endDate, days), updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, "membership_frozen", req, role, { id: req.params.id, days, reason });
    res.json({ success: true });
  }));

  router.post("/members/:id/unfreeze", limiter, verifyUser, guard("gym.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const today = todayIST();
    const ref = db.doc(`${col(businessId, "gym_members")}/${clean(req.params.id, 60)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw fail(404, "Member not found.");
      const m = snap.data();
      if (memberStatus(m, today) !== "frozen") throw fail(409, "This membership is not frozen.");
      const unused = daysBetween(today, m.frozenUntil) + 1;                  // days of the freeze not used, given back
      tx.update(ref, { frozenFrom: "", frozenUntil: "", endDate: addDays(m.endDate, -unused), updatedAt: FieldValue.serverTimestamp() });
    });
    await audit(db, businessId, "membership_unfrozen", req, role, { id: req.params.id });
    res.json({ success: true });
  }));

  /* ---------- void ---------- */
  router.post("/sales/:saleId/void", limiter, verifyUser, guard("gym.void"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx;
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for voiding this bill.");
    const saleRef = db.doc(`${col(businessId, "gym_sales")}/${clean(req.params.saleId, 60)}`);
    await db.runTransaction(async tx => {
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists) throw fail(404, "Bill not found.");
      const sale = saleSnap.data();
      if (sale.status === "void") throw fail(409, "This bill is already void.");
      const memberRef = db.doc(`${col(businessId, "gym_members")}/${sale.memberId}`);
      const memberSnap = await tx.get(memberRef);
      const now = FieldValue.serverTimestamp();
      if (memberSnap.exists) {
        const m = memberSnap.data();
        if (m.lastSaleId !== saleRef.id) throw fail(409, "A later membership was sold to this member. Void that one first.");
        if (m.endDate !== sale.endDate) throw fail(409, "The membership was changed after this sale (for example frozen), so it cannot be voided.");
        tx.update(memberRef, { planId: sale.prev.planId, planName: sale.prev.planName, startDate: sale.prev.startDate, endDate: sale.prev.endDate, lastSaleId: sale.prev.lastSaleId, updatedAt: now });
      }
      tx.update(saleRef, { status: "void", voidReason: reason, voidedBy: req.user.uid, voidedAt: now });
    });
    await audit(db, businessId, "sale_voided", req, role, { id: req.params.saleId, reason });
    res.json({ success: true });
  }));

  return router;
}
