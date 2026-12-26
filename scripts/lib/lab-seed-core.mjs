/* Pure planning and writing logic for the laboratory staging seed. The CLI (scripts/lab-staging-seed.mjs) injects the real
   Firebase Admin handles; the tests inject the in-memory stub. Nothing here holds a password: callers pass a generator. */
import { LAB_BASE_ROLE } from "../../public/js/rbac.js";

export const PRODUCTION_PROJECTS = ["scan2serve-23bf6"];
export const SEED_DOMAIN = "example.com";            // reserved for documentation: these addresses cannot receive mail

const DAY = 86_400_000;
const day = (now, n) => new Date(now.getTime() + n * DAY);
export const STAFF = [
  { key: "owner", label: "Owner", role: "owner" },
  { key: "frontdesk", label: "Front desk", role: "member", labRole: "front_desk" },
  { key: "tech", label: "Technician", role: "member", labRole: "technician" },
  { key: "pathologist", label: "Pathologist", role: "member", labRole: "pathologist" },
  { key: "labmanager", label: "Lab manager", role: "member", labRole: "lab_manager" }
];

/* Three fictional laboratories, each in a different subscription state so every banner and lock can be tried. */
export function labPlans(now = new Date()) {
  return [
    { id: "STG_LAB_ALPHA", slug: "alpha", name: "Staging Lab Alpha (fictional)", city: "Patna", note: "active plan, 40 days left", fields: { subscriptionStatus: "active", billingState: "staging", planExpiryDate: day(now, 40) } },
    { id: "STG_LAB_BRAVO", slug: "bravo", name: "Staging Lab Bravo (fictional)", city: "Darbhanga", note: "plan ended 2 days ago: grace period", fields: { subscriptionStatus: "active", billingState: "staging", planExpiryDate: day(now, -2) } },
    { id: "STG_LAB_CHARLIE", slug: "charlie", name: "Staging Lab Charlie (fictional)", city: "Gaya", note: "never paid: locked until a trial is started in Super Admin", fields: { subscriptionStatus: "expired", billingState: "awaiting_first_payment" } }
  ];
}
export const emailFor = (lab, staff) => `${lab.slug}.${staff.key}@${SEED_DOMAIN}`;
const emailKey = email => email.replaceAll("@", "_").replaceAll(".", "_");

export function assertSafeTarget({ project, confirm }) {
  if (!project) throw new Error("Pass --project <your staging Firebase project id>.");
  if (PRODUCTION_PROJECTS.includes(project)) throw new Error(`Refusing to seed "${project}": that is the production project. Use a separate staging project.`);
  if (!confirm) throw new Error("Add --confirm-staging to confirm this is a staging project you may write fictional data to.");
}

/* Writes one laboratory and its five staff. Creates what is missing and never touches what exists: an existing business,
   sign-in or membership is reported and skipped. Returns null when the business already exists. */
async function writeLab({ db, auth, lab, now, makePassword, skipped }) {
  const businessRef = db.doc(`restaurants/${lab.id}`);
  if ((await businessRef.get()).exists) { skipped.push(`${lab.id}: business already exists, left untouched`); return null; }
  const members = [];
  for (const staff of STAFF) {
    const email = emailFor(lab, staff);
    let user = null;
    try { user = await auth.getUserByEmail(email); } catch (error) { if (error.code !== "auth/user-not-found") throw error; }
    if (user) { skipped.push(`${email}: sign-in already exists, password unchanged`); members.push({ staff, email, uid: user.uid, password: "" }); continue; }
    const password = makePassword();
    user = await auth.createUser({ email, password, displayName: `${staff.label} (${lab.slug})`, emailVerified: true });
    members.push({ staff, email, uid: user.uid, password });
  }
  const owner = members.find(m => m.staff.key === "owner");
  await businessRef.set({ name: lab.name, restaurantName: lab.name, restaurantId: lab.id, slug: lab.id.toLowerCase(), businessType: "laboratory", productId: "laboratory",
    city: lab.city, adminUid: owner.uid, ownerUid: owner.uid, status: "active", staging: true, createdVia: lab.createdVia || "staging-seed", createdAt: now, updatedAt: now, ...lab.fields });
  await db.doc(`restaurants/${lab.id}/branches/main`).set({ name: "Main", main: true, status: "active", createdAt: now });
  await db.doc(`restaurants/${lab.id}/private/profile`).set({ adminEmail: owner.email, ownerName: "Demo owner", updatedAt: now }, { merge: true });
  for (const m of members) {
    const platformRole = m.staff.labRole ? LAB_BASE_ROLE[m.staff.labRole] : "owner";
    await db.doc(`memberships/${m.uid}_${lab.id}`).set({ uid: m.uid, email: m.email, businessId: lab.id, role: platformRole, ...(m.staff.labRole ? { labRole: m.staff.labRole } : {}), branchIds: [], status: "active", source: lab.createdVia || "staging-seed", createdAt: now, updatedAt: now });
    await db.doc(`restaurants/${lab.id}/users/${emailKey(m.email)}`).set({ uid: m.uid, name: m.staff.label, email: m.email, role: platformRole === "owner" ? "admin" : platformRole, restaurantId: lab.id, status: "active", createdAt: now, updatedAt: now }, { merge: true });
  }
  return { lab, members };
}

export async function runSeed({ db, auth, now = new Date(), makePassword }) {
  const created = [], skipped = [];
  for (const lab of labPlans(now)) { const done = await writeLab({ db, auth, lab, now, makePassword, skipped }); if (done) created.push(done); }
  return { created, skipped };
}

/* One demo laboratory made from Super Admin. It is flagged demo, runs a trial that ends by itself, holds no patient data
   until someone registers a fictional one, and its sign-ins use the reserved example.com domain (they cannot receive mail). */
export const DEMO_DAYS = 14;
export async function createDemoLab({ db, auth, now = new Date(), makePassword, suffix }) {
  if (!/^[a-z0-9]{6,12}$/.test(suffix)) throw new Error("bad suffix");
  const end = day(now, DEMO_DAYS);
  const lab = { id: `DEMO_LAB_${suffix.toUpperCase()}`, slug: `demo${suffix}`, name: `Demo Laboratory ${suffix.toUpperCase()} (fictional)`, city: "Demo city", createdVia: "super-admin-demo",
    fields: { demo: true, subscriptionStatus: "active", billingState: "trial", planExpiryDate: end, expiryDate: end, trialEndsOn: end.toISOString().slice(0, 10), trialGrantedAt: now } };
  const skipped = [], done = await writeLab({ db, auth, lab, now, makePassword, skipped });
  if (!done) throw new Error("A demo laboratory with this id already exists.");
  return done;
}
