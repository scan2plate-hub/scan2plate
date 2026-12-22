/* =========================================================
   BRIDGE API

   Staff side  (/api/bridge/:businessId, Firebase sign-in + role)
     POST /pairing               one-time code to connect a computer      (bridge.manage)
     POST /jobs                  queue a print job for a device           (bridge.print)
     POST /devices/:id/revoke    disconnect a computer for good           (bridge.manage)

   Agent side  (/api/bridge/agent, the device's own token)
     POST /pair                  exchange the code for a device token (shown once)
     POST /heartbeat             "I'm alive" + the printers I can reach
     POST /jobs/claim            take queued jobs (each is handed out once)
     POST /jobs/:id/result       report printed or failed

   Secrets: the device token is `<deviceId>.<secret>`; only the SHA-256 of the
   secret is stored, in a top-level collection no browser can read. Pairing
   codes are stored only as hashes, expire in 10 minutes and work once.
   A job is handed to an agent exactly once and never retried automatically:
   a job that is never confirmed becomes "unconfirmed" so a person decides
   whether to reprint, because printing a receipt twice is worse than asking.
========================================================= */
import express from "express";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { resolveAccess, clean } from "./access.js";
import { can } from "../public/js/rbac.js";
import { isLegacyLocked } from "../public/js/subscription-core.js";
import {
  validateLines, JOB_KINDS, PRINTER_TYPES, PAIRING_TTL_MS, PAIRING_ALPHABET, QUEUED_EXPIRES_MS, UNCONFIRMED_AFTER_MS, testReceiptLines
} from "../public/js/bridge-core.js";

const sha = value => createHash("sha256").update(String(value)).digest("hex");
const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const fail = (status, error) => Object.assign(new Error(error), { status });
const col = (id, name) => `restaurants/${id}/${name}`;
const newCode = () => Array.from(randomBytes(8), b => PAIRING_ALPHABET[b % PAIRING_ALPHABET.length]).join("");
const CLAIM_MAX = 5;

export function createBridgeRouters({ getFirestore, FieldValue, verifyUser, limiter, pairLimiter, agentLimiter }) {
  const staff = express.Router({ mergeParams: true });
  const agent = express.Router();

  async function audit(db, businessId, action, actor, role, details = {}) {
    try {
      await db.collection("auditLogs").add({ restaurantId: businessId, action, performedBy: actor.email || actor.uid || "bridge-device", performedByUid: actor.uid || "", role, source: "bridge-api", details, createdAt: FieldValue.serverTimestamp() });
    } catch (error) { console.warn("bridge audit log failed:", error.message); }
  }
  const run = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      if (error.status) return res.status(error.status).json({ success: false, error: error.message });
      console.error("bridge route failed:", error.message);
      res.status(500).json({ success: false, error: "Something went wrong. Please try again." });
    }
  };
  const guard = permission => async (req, res, next) => {
    try {
      const db = getFirestore();
      const access = await resolveAccess(db, req.user, req.params.businessId);
      if (!access) return res.status(404).json({ success: false, error: "Business not found." });
      if (!can(access.role, permission)) return res.status(403).json({ success: false, error: "You do not have permission to do this." });
      if (isLegacyLocked(access.business)) return res.status(402).json({ success: false, error: "This business's subscription is not active. Renew it to continue." });
      req.ctx = { db, ...access };
      next();
    } catch (error) {
      console.error("bridge guard failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify access." });
    }
  };

  /* ================= staff: pairing, jobs, revoke ================= */
  staff.get("/devices", limiter, verifyUser, guard("bridge.print"), run(async (req, res) => {
    const { db, businessId } = req.ctx;
    const devices = (await db.collection(col(businessId, "bridge_devices")).get()).docs.map(d => ({ id: d.id, name: d.data().name, revoked: d.data().revoked === true, printers: d.data().printers || [], lastSeenMs: d.data().lastSeenMs || 0, version: d.data().version || "" }));
    const jobs = (await db.collection(col(businessId, "bridge_jobs")).orderBy("queuedAtMs", "desc").limit(20).get()).docs.map(d => ({ id: d.id, deviceId: d.data().deviceId, printerId: d.data().printerId, kind: d.data().kind, status: d.data().status, error: d.data().error || "", note: d.data().note || "", queuedAtMs: d.data().queuedAtMs }));
    res.json({ success: true, devices, jobs, now: Date.now() });
  }));

  staff.post("/pairing", limiter, verifyUser, guard("bridge.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, code = newCode(), now = Date.now();
    await db.doc(`bridgePairings/${sha(code)}`).set({ businessId, expiresAtMs: now + PAIRING_TTL_MS, used: false, createdBy: req.user.uid, createdAt: FieldValue.serverTimestamp() });
    await audit(db, businessId, "bridge_pairing_code_created", req.user, role);
    res.status(201).json({ success: true, code, expiresInSeconds: PAIRING_TTL_MS / 1000 });
  }));

  staff.post("/jobs", limiter, verifyUser, guard("bridge.print"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, body = req.body || {};
    const kind = String(body.kind || "receipt");
    if (!JOB_KINDS.includes(kind)) throw fail(400, "Unknown job type.");
    const deviceId = clean(body.deviceId, 60), printerId = clean(body.printerId, 40);
    const device = await db.doc(`${col(businessId, "bridge_devices")}/${deviceId}`).get();
    if (!device.exists || device.data().revoked) throw fail(400, "Choose a connected computer.");
    const printers = device.data().printers || [];
    if (!printers.some(p => p.id === printerId)) throw fail(400, "That printer is not reported by this computer.");
    let lines;
    if (kind === "test") lines = testReceiptLines(req.ctx.business.restaurantName || req.ctx.business.name);
    else { const checked = validateLines(body.lines); if (!checked.ok) throw fail(400, checked.error); lines = checked.lines; }
    const paper = [58, 80].includes(Number(body.paper)) ? Number(body.paper) : 80;
    const ref = db.collection(col(businessId, "bridge_jobs")).doc();
    await ref.set({ deviceId, printerId, kind, lines, paper, status: "queued", attempts: 0, queuedAtMs: Date.now(), createdBy: req.user.uid, createdByEmail: req.user.email || "", createdAt: FieldValue.serverTimestamp() });
    await audit(db, businessId, "bridge_job_queued", req.user, role, { id: ref.id, kind, deviceId });
    res.status(201).json({ success: true, id: ref.id });
  }));

  staff.post("/devices/:id/revoke", limiter, verifyUser, guard("bridge.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, id = clean(req.params.id, 60);
    const ref = db.doc(`${col(businessId, "bridge_devices")}/${id}`);
    const snap = await ref.get();
    if (!snap.exists) throw fail(404, "Device not found.");
    if (snap.data().revoked) throw fail(409, "This device is already disconnected.");
    await db.doc(`bridgeSecrets/${id}`).delete();                    // the token stops working immediately
    await ref.set({ revoked: true, revokedBy: req.user.uid, revokedAt: FieldValue.serverTimestamp() }, { merge: true });
    await audit(db, businessId, "bridge_device_revoked", req.user, role, { id });
    res.json({ success: true });
  }));

  /* ================= agent: pair ================= */
  agent.post("/pair", pairLimiter, run(async (req, res) => {
    const db = getFirestore(), code = String(req.body?.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code.length !== 8) throw fail(400, "Enter the 8-character pairing code.");
    const name = clean(req.body?.name, 60) || "Computer", codeRef = db.doc(`bridgePairings/${sha(code)}`);
    const deviceRef = db.collection("bridgeDevicesIndex").doc();                       // only to mint a unique id
    const deviceId = deviceRef.id, secret = randomBytes(32).toString("hex");
    let businessId = "";
    await db.runTransaction(async tx => {
      const snap = await tx.get(codeRef);
      if (!snap.exists || snap.data().used || snap.data().expiresAtMs < Date.now()) throw fail(400, "That pairing code is wrong or has expired. Create a new one.");
      businessId = snap.data().businessId;
      const now = FieldValue.serverTimestamp();
      tx.update(codeRef, { used: true, usedAt: now });
      tx.set(db.doc(`${col(businessId, "bridge_devices")}/${deviceId}`), { name, revoked: false, printers: [], lastSeenMs: 0, version: "", pairedAt: now });
      tx.set(db.doc(`bridgeSecrets/${deviceId}`), { businessId, tokenHash: sha(secret), createdAt: now });
    });
    await audit(db, businessId, "bridge_device_paired", {}, "bridge", { id: deviceId, name });
    res.status(201).json({ success: true, deviceToken: `${deviceId}.${secret}`, deviceId, businessId });
  }));

  /* ================= agent: authenticated by device token ================= */
  const deviceAuth = async (req, res, next) => {
    try {
      const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""), dot = token.indexOf(".");
      if (dot < 1) return res.status(401).json({ success: false, error: "Device token required." });
      const deviceId = token.slice(0, dot), secret = token.slice(dot + 1);
      if (deviceId.includes("/")) return res.status(401).json({ success: false, error: "Invalid device token." });
      const db = getFirestore(), snap = await db.doc(`bridgeSecrets/${deviceId}`).get();
      if (!snap.exists || !safeEqual(snap.data().tokenHash, sha(secret))) return res.status(401).json({ success: false, error: "Invalid or revoked device token." });
      const businessId = snap.data().businessId, business = await db.doc(`restaurants/${businessId}`).get();
      if (!business.exists || isLegacyLocked(business.data())) return res.status(402).json({ success: false, error: "This business's subscription is not active." });
      req.device = { db, deviceId, businessId };
      next();
    } catch (error) {
      console.error("bridge device auth failed:", error.message);
      res.status(500).json({ success: false, error: "Could not verify the device." });
    }
  };

  agent.post("/heartbeat", agentLimiter, deviceAuth, run(async (req, res) => {
    const { db, deviceId, businessId } = req.device;
    const printers = (Array.isArray(req.body?.printers) ? req.body.printers : []).slice(0, 10)
      .map(p => ({ id: clean(p?.id, 40), name: clean(p?.name, 60) || clean(p?.id, 40), type: PRINTER_TYPES.includes(p?.type) ? p.type : "tcp" })).filter(p => p.id);
    await db.doc(`${col(businessId, "bridge_devices")}/${deviceId}`).set({ printers, version: clean(req.body?.version, 20), lastSeenMs: Date.now() }, { merge: true });
    res.json({ success: true });
  }));

  agent.post("/jobs/claim", agentLimiter, deviceAuth, run(async (req, res) => {
    const { db, deviceId, businessId } = req.device, now = Date.now(), claimed = [];
    await db.runTransaction(async tx => {
      const queued = (await tx.get(db.collection(col(businessId, "bridge_jobs")).where("deviceId", "==", deviceId).where("status", "==", "queued").limit(50))).docs;
      const sent = (await tx.get(db.collection(col(businessId, "bridge_jobs")).where("deviceId", "==", deviceId).where("status", "==", "sent").limit(50))).docs;
      const stamp = FieldValue.serverTimestamp();
      for (const d of sent) if (now - Number(d.data().sentAtMs) > UNCONFIRMED_AFTER_MS) tx.update(d.ref, { status: "unconfirmed", note: "The computer took this job but never confirmed it. Check the printer before reprinting." });
      const live = [];
      for (const d of queued.sort((a, b) => Number(a.data().queuedAtMs) - Number(b.data().queuedAtMs))) {
        if (now - Number(d.data().queuedAtMs) > QUEUED_EXPIRES_MS) tx.update(d.ref, { status: "expired", note: "Not collected within 10 minutes; reprint if still needed." });
        else live.push(d);
      }
      for (const d of live.slice(0, CLAIM_MAX)) {
        tx.update(d.ref, { status: "sent", attempts: 1, sentAtMs: now, sentAt: stamp });
        claimed.push({ id: d.id, printerId: d.data().printerId, kind: d.data().kind, lines: d.data().lines, paper: d.data().paper });
      }
    });
    res.json({ success: true, jobs: claimed });
  }));

  agent.post("/jobs/:id/result", agentLimiter, deviceAuth, run(async (req, res) => {
    const { db, deviceId, businessId } = req.device, ok = req.body?.ok === true, error = clean(req.body?.error, 200);
    const ref = db.doc(`${col(businessId, "bridge_jobs")}/${clean(req.params.id, 60)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().deviceId !== deviceId) throw fail(404, "Job not found.");            // another computer's job is "not found"
      if (!["sent", "unconfirmed"].includes(snap.data().status)) throw fail(409, `This job is already ${snap.data().status}.`);
      tx.update(ref, ok ? { status: "done", doneAt: FieldValue.serverTimestamp(), note: "" } : { status: "failed", error: error || "The printer did not accept the job.", doneAt: FieldValue.serverTimestamp() });
    });
    res.json({ success: true });
  }));

  return { staff, agent };
}
