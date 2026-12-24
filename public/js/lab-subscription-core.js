/* =========================================================
   LABORATORY SUBSCRIPTION STATE

   Built on the fields every business already has (status, subscriptionStatus, planExpiryDate/expiryDate, billingState),
   so Super Admin's Renew button, the Razorpay webhook mirror and the owner's renew page keep working unchanged.
   Only two laboratory-specific fields exist, both written by Super Admin's "Start trial" action:
     trialEndsOn   the last day of a free trial. While the expiry date is on or before it, the state is "trial"; once a
                   paid renewal moves the expiry date later, the laboratory is simply "active". Nothing to clear.
     trialGrantedAt  so a trial is given once.

   States
     active          paid and not near the end
     renewal_due     active, ending within RENEWAL_NOTICE_DAYS (a notice is shown, nothing is restricted)
     trial           free trial running
     grace           the plan ended but the laboratory may still work for LAB_GRACE_DAYS, with a warning
     lapsed          grace over or trial over: read-only. Issued reports and data export stay available.
     awaiting_payment  never paid: locked until the first payment
     suspended       locked by Super Admin: nothing is available except the public report check
   Days are counted as Indian calendar days; the expiry day itself is still a working day.
========================================================= */
export const LAB_GRACE_DAYS = 7;
export const RENEWAL_NOTICE_DAYS = 7;
export const TRIAL_MAX_DAYS = 60;

const IST_MS = 330 * 60_000;
const dayString = date => new Date(date.getTime() + IST_MS).toISOString().slice(0, 10);
/** "YYYY-MM-DD" for a date string, Date, Firestore Timestamp or ISO text; "" when there is none. */
export function dayOf(value) {
  if (!value) return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const date = typeof value.toDate === "function" ? value.toDate() : value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : dayString(date);
}
const dayNumber = day => Math.round(Date.parse(`${day}T00:00:00Z`) / 864e5);
export const addDays = (day, n) => new Date((dayNumber(day) + n) * 864e5).toISOString().slice(0, 10);
export const daysBetween = (from, to) => dayNumber(to) - dayNumber(from);

export function labSubscription(business = {}, now = new Date()) {
  const lower = v => String(v || "").trim().toLowerCase();
  const today = dayString(now), expiry = dayOf(business.planExpiryDate || business.expiryDate), trialEnds = dayOf(business.trialEndsOn);
  const base = { today, expiresOn: expiry, daysLeft: null, trialEndsOn: trialEnds, graceEndsOn: "", graceDaysLeft: null };
  const result = (state, extra) => ({ ...base, state, locked: false, readOnly: false, ...extra });

  if (lower(business.status) === "suspended" || lower(business.subscriptionStatus) === "suspended") {
    return result("suspended", { locked: true, message: "This laboratory has been suspended. Please contact SCAN2PLATE support." });
  }
  if (!expiry) {
    if (lower(business.subscriptionStatus) === "expired" || lower(business.status) === "expired") {
      return result("awaiting_payment", { locked: true, message: "Complete the first payment to start using this laboratory." });
    }
    return result("active", { message: "" });
  }
  const left = daysBetween(today, expiry);
  if (left >= 0) {
    if (lower(business.subscriptionStatus) === "expired") return result("lapsed", { locked: true, readOnly: true, daysLeft: left, message: "This laboratory's subscription is marked ended. Renew to continue. Issued reports and data export stay available." });
    if (trialEnds && expiry <= trialEnds) return result("trial", { daysLeft: left, message: left === 0 ? "Your free trial ends today." : `Free trial: ${left} day${left === 1 ? "" : "s"} left.` });
    if (left <= RENEWAL_NOTICE_DAYS) return result("renewal_due", { daysLeft: left, message: left === 0 ? "Your subscription ends today. Renew to avoid interruption." : `Your subscription ends in ${left} day${left === 1 ? "" : "s"}. Renew to avoid interruption.` });
    return result("active", { daysLeft: left, message: "" });
  }
  const lapsedFor = -left;
  if (trialEnds && expiry <= trialEnds) return result("lapsed", { locked: true, readOnly: true, daysLeft: left, message: "Your free trial has ended. Subscribe to continue. Issued reports and data export stay available." });
  const graceEnds = addDays(expiry, LAB_GRACE_DAYS);
  if (lapsedFor <= LAB_GRACE_DAYS) {
    const graceLeft = LAB_GRACE_DAYS - lapsedFor;
    return result("grace", { daysLeft: left, graceEndsOn: graceEnds, graceDaysLeft: graceLeft, message: `Your subscription ended on ${expiry}. You can keep working until ${graceEnds}. Renew now to avoid losing access.` });
  }
  return result("lapsed", { locked: true, readOnly: true, daysLeft: left, graceEndsOn: graceEnds, graceDaysLeft: 0, message: "This laboratory's subscription has ended. Renew to continue. Issued reports and data export stay available." });
}

/** A free trial may be granted once, for 1 to TRIAL_MAX_DAYS days, and never to shorten a paid plan or unsuspend a laboratory. */
export function planTrial(business = {}, days, now = new Date()) {
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > TRIAL_MAX_DAYS) return { ok: false, error: `Choose a trial of 1 to ${TRIAL_MAX_DAYS} days.` };
  const state = labSubscription(business, now);
  if (state.state === "suspended") return { ok: false, error: "This laboratory is suspended. Reactivate it first." };
  if (business.trialGrantedAt) return { ok: false, error: "A free trial was already given to this laboratory." };
  const endsOn = addDays(state.today, n);
  if (state.expiresOn && state.expiresOn >= endsOn) return { ok: false, error: "This laboratory already has a plan that runs longer than that trial." };
  return { ok: true, trialEndsOn: endsOn };
}
