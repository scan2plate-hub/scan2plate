/* =========================================================
   LAB CULTURE & SENSITIVITY (Phase D)
   - Platform lists (specimens, organisms, antibiotics): Super Admin only, collection labCultureRef (closed to browsers).
   - Per laboratory (labData/{id}, closed to browsers): its antibiotic panels, its breakpoints, which tests are culture tests,
     and the culture results themselves (stored in lab_results beside numeric results, so verify / approve / amend / report all apply).
   Nothing clinical ships in code: no breakpoint numbers, no panels. S/I/R is filled only from a breakpoint the laboratory typed from its own
   standard, and a hand-chosen result that disagrees is kept and recorded. The laboratory's qualified staff remain responsible for the report.
========================================================= */
import { REFERENCE_KINDS, STARTER_SPECIMENS, STARTER_ORGANISMS, STARTER_ANTIBIOTICS, validateReference, validateBreakpoint, validatePanel, sanitiseCultureEntry, cultureDraftError, cultureValidationError, applyInterpretation, cultureReportContent } from "../public/js/lab-culture-core.js";

const REF = "labCultureRef", clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const fail = (status, error) => Object.assign(new Error(error), { status });
const SCAN = 1500;
const stripTimes = d => { const { createdAt, updatedAt, ...rest } = d.data(); return { id: d.id, ...rest }; };

/* ---------- Super Admin: platform lists ---------- */
export function mountCultureAdmin({ router, getFirestore, FieldValue, run, audit }) {
  const starters = { specimens: () => STARTER_SPECIMENS.map(name => ({ name })), organisms: () => STARTER_ORGANISMS, antibiotics: () => STARTER_ANTIBIOTICS };
  const kindOf = req => { const k = clean(req.params.kind, 20); if (!REFERENCE_KINDS.includes(k)) throw fail(404, "Unknown list."); return k; };

  router.get("/lab-culture", run(async (req, res) => {
    const docs = (await getFirestore().collection(REF).limit(SCAN).get()).docs.map(d => ({ id: d.id, ...stripTimes(d) }));
    const by = k => docs.filter(d => d.kind === k).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    res.json({ success: true, specimens: by("specimens"), organisms: by("organisms"), antibiotics: by("antibiotics") });
  }));

  router.post("/lab-culture/:kind", run(async (req, res) => {
    const kind = kindOf(req), v = validateReference(kind, req.body || {});
    if (v.error) throw fail(400, v.error);
    const db = getFirestore(), ref = db.doc(`${REF}/${v.id}`), snap = await ref.get(), now = FieldValue.serverTimestamp();
    await ref.set({ kind, ...v.data, updatedAt: now, ...(snap.exists ? {} : { createdAt: now }) }, { merge: true });
    await audit("lab_culture_ref_saved", req, { kind, id: v.id, created: !snap.exists });
    res.status(snap.exists ? 200 : 201).json({ success: true, id: v.id, created: !snap.exists });
  }));

  // Adds only what is missing (by name); never edits or removes anything the Super Admin already has.
  router.post("/lab-culture/:kind/starter", run(async (req, res) => {
    const kind = kindOf(req), db = getFirestore(), existing = new Set((await db.collection(REF).limit(SCAN).get()).docs.filter(d => d.data().kind === kind).map(d => d.id));
    const batch = db.batch(); let added = 0; const now = FieldValue.serverTimestamp();
    for (const item of starters[kind]()) {
      const v = validateReference(kind, item);
      if (v.error || existing.has(v.id)) continue;
      batch.set(db.doc(`${REF}/${v.id}`), { kind, ...v.data, createdAt: now, updatedAt: now }); added++;
    }
    if (added) await batch.commit();
    await audit("lab_culture_ref_starter", req, { kind, added });
    res.json({ success: true, added });
  }));

  router.post("/lab-culture/:kind/:id/active", run(async (req, res) => {
    const kind = kindOf(req), ref = getFirestore().doc(`${REF}/${clean(req.params.id, 90)}`), snap = await ref.get();
    if (!snap.exists || snap.data().kind !== kind) throw fail(404, "Not found.");
    await ref.update({ active: req.body?.active !== false, updatedAt: FieldValue.serverTimestamp() });
    await audit("lab_culture_ref_active", req, { kind, id: ref.id, active: req.body?.active !== false });
    res.json({ success: true });
  }));
}

/* ---------- a laboratory ---------- */
export async function cultureTestIds(db, col, businessId) {
  const snap = await db.doc(`${col(businessId, "lab_settings")}/culture`).get();
  return new Set(snap.exists ? snap.data().testIds || [] : []);
}

export function mountLabCulture({ router, limiter, verifyUser, guard, run, audit, col, FieldValue, loadOrder, ensureSamples, publicSample, resultId, isoNow, stableStringify, ENTRY_STATES, isLocked, REASON_MIN }) {
  const settingsRef = (db, b) => db.doc(`${col(b, "lab_settings")}/culture`);
  const loadRef = async db => (await db.collection(REF).limit(SCAN).get()).docs.map(d => ({ id: d.id, ...stripTimes(d) }));
  const own = (db, b, name) => db.collection(col(b, name)).limit(2000).get();
  const live = d => ({ ...stripTimes(d), isActive: d.data().active !== false });

  router.get("/culture/reference", limiter, verifyUser, guard("lab.results", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId } = req.ctx;
    const [ref, panels, ids] = await Promise.all([loadRef(db), own(db, businessId, "lab_culture_panels"), cultureTestIds(db, col, businessId)]);
    const pick = k => ref.filter(r => r.kind === k && r.active !== false).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    res.json({ success: true, specimens: pick("specimens"), organisms: pick("organisms"), antibiotics: pick("antibiotics"), panels: panels.docs.map(live).filter(p => p.isActive), cultureTestIds: [...ids] });
  }));

  /* which of this laboratory's tests are culture tests */
  router.get("/culture/tests", limiter, verifyUser, guard("lab.manage", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId } = req.ctx, ids = await cultureTestIds(db, col, businessId);
    const tests = (await db.collection(col(businessId, "lab_tests")).limit(3000).get()).docs.map(d => ({ id: d.id, name: d.data().name, code: d.data().code || "", culture: ids.has(d.id) })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    res.json({ success: true, tests });
  }));
  router.post("/culture/tests/:testId", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, testId = clean(req.params.testId, 60), on = req.body?.culture === true;
    if (!(await db.doc(`${col(businessId, "lab_tests")}/${testId}`).get()).exists) throw fail(404, "Test not found.");
    const ref = settingsRef(db, businessId);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), ids = new Set(snap.exists ? snap.data().testIds || [] : []);
      if (on) ids.add(testId); else ids.delete(testId);
      if (ids.size > 300) throw fail(400, "A laboratory can have at most 300 culture tests.");
      tx.set(ref, { testIds: [...ids], updatedAt: FieldValue.serverTimestamp(), updatedBy: req.user.uid }, { merge: true });
    });
    await audit(db, businessId, on ? "culture_test_on" : "culture_test_off", req, role, { testId });
    res.json({ success: true });
  }));

  /* panels and breakpoints (the laboratory's own) */
  for (const [path, name, check] of [["panels", "lab_culture_panels", validatePanel], ["breakpoints", "lab_breakpoints", validateBreakpoint]]) {
    router.get(`/culture/${path}`, limiter, verifyUser, guard("lab.manage", { keepReadable: true }), run(async (req, res) => {
      const { db, businessId } = req.ctx;
      res.json({ success: true, [path]: (await own(db, businessId, name)).docs.map(live) });
    }));
    router.post(`/culture/${path}`, limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
      const { db, businessId, role } = req.ctx, v = check(req.body || {});
      if (v.error) throw fail(400, v.error);
      const ref = db.doc(`${col(businessId, name)}/${v.id}`);
      let created = false;
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref); created = !snap.exists; const now = FieldValue.serverTimestamp();
        const history = [...(snap.exists ? snap.data().history || [] : []), { at: isoNow(), by: req.user.uid, data: v.data }].slice(-20);
        tx.set(ref, { ...v.data, history, version: (snap.exists ? snap.data().version || 0 : 0) + 1, updatedAt: now, updatedBy: req.user.uid, ...(snap.exists ? {} : { createdAt: now }) }, { merge: true });
      });
      await audit(db, businessId, `culture_${path.slice(0, -1)}_saved`, req, role, { id: v.id, created });
      res.status(created ? 201 : 200).json({ success: true, id: v.id });
    }));
    router.post(`/culture/${path}/:id/active`, limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
      const { db, businessId, role } = req.ctx, ref = db.doc(`${col(businessId, name)}/${clean(req.params.id, 200)}`);
      if (!(await ref.get()).exists) throw fail(404, "Not found.");
      await ref.update({ active: req.body?.active !== false, updatedAt: FieldValue.serverTimestamp() });
      await audit(db, businessId, `culture_${path.slice(0, -1)}_active`, req, role, { id: ref.id, active: req.body?.active !== false });
      res.json({ success: true });
    }));
  }

  /* the culture result of one test in one order */
  async function context(db, businessId, orderId, testId) {
    const order = await loadOrder(db, businessId, orderId);
    if (order.status === "cancelled") throw fail(409, "This order was cancelled.");
    const line = (order.tests || []).find(t => t.id === testId);
    if (!line) throw fail(404, "That test is not part of this order.");
    if (!(await cultureTestIds(db, col, businessId)).has(testId)) throw fail(409, "This test is not set up as a culture test. Turn it on in the Culture tab.");
    await ensureSamples(db, businessId, order.id, order);
    const samples = (await db.collection(col(businessId, "lab_samples")).where("orderId", "==", order.id).get()).docs.map(publicSample);
    const sample = samples.filter(x => x.testIds.includes(testId)).sort((a, b) => (b.attempt || 0) - (a.attempt || 0))[0] || null;
    const snap = await db.doc(`${col(businessId, "lab_results")}/${resultId(order.id, testId)}`).get();
    return { order, line, sample, existing: snap.exists ? snap.data() : null };
  }
  const present = (c, ctx) => ({
    success: true, test: { id: c.line.id, name: c.line.name }, culture: c.existing?.culture || null, status: c.existing?.status || "", verifiedAt: c.existing?.verifiedAt || "", approvedAt: c.existing?.approvedAt || "", complete: c.existing?.complete === true,
    sample: c.sample ? { id: c.sample.id, accession: c.sample.accession, status: c.sample.status } : null, canEnter: !!c.sample && ENTRY_STATES.has(c.sample.status) && !isLocked(c.existing),
    history: (c.existing?.history || []).slice(-20).reverse(), ...(ctx || {})
  });

  router.get("/orders/:id/culture/:testId", limiter, verifyUser, guard("lab.results"), run(async (req, res) => {
    const { db, businessId } = req.ctx;
    res.json(present(await context(db, businessId, clean(req.params.id, 60), clean(req.params.testId, 60))));
  }));

  const save = amend => run(async (req, res) => {
    const { db, businessId, role } = req.ctx, orderId = clean(req.params.id, 60), testId = clean(req.params.testId, 60);
    const c = await context(db, businessId, orderId, testId);
    if (amend) { if (!c.existing) throw fail(404, "There is no saved result to amend."); }
    else {
      if (isLocked(c.existing)) throw fail(409, "This result is approved and locked. An approver can amend it, with a reason.");
      if (!c.sample || !ENTRY_STATES.has(c.sample.status)) throw fail(409, "Receive the sample before entering results.");
    }
    const s = sanitiseCultureEntry(req.body?.culture);
    if (s.error) throw fail(400, s.error);
    const entry = s.entry, draft = cultureDraftError([{ ...entry, testName: c.line.name }]);
    if (draft) throw fail(400, draft);
    const bps = (await own(db, businessId, "lab_breakpoints")).docs.map(live);
    const overrides = applyInterpretation(entry, bps, "");
    const problem = cultureValidationError([{ ...entry, testName: c.line.name }]), complete = !problem && entry.cultureResult !== "Pending";
    const before = c.existing?.culture ? stableStringify(c.existing.culture) : "";
    if (before === stableStringify(entry)) return res.json({ success: true, unchanged: true, complete, culture: entry });
    const corrected = c.existing?.complete === true, reason = clean(req.body?.reason, 200);
    if ((corrected || amend) && reason.length < REASON_MIN) throw fail(400, amend ? "Enter the reason for amending this result." : "Enter the reason for changing a saved result.");
    const ref = db.doc(`${col(businessId, "lab_results")}/${resultId(orderId, testId)}`);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref), cur = snap.exists ? snap.data() : null;
      if (!!cur !== !!c.existing || (cur && (cur.history || []).length !== (c.existing.history || []).length)) throw fail(409, "This result was just changed by someone else. Reload and try again.");
      const wasApproved = cur?.status === "approved", now = FieldValue.serverTimestamp();
      const history = [...(cur?.history || []), { at: isoNow(), by: req.user.uid, action: amend ? "culture amended" : corrected ? "culture corrected" : "culture saved", ...(corrected || amend ? { reason } : {}), ...(overrides.length ? { overrides } : {}) }].slice(-200);
      const revisions = wasApproved ? [...(cur.revisions || []), { revision: cur.revision || 0, culture: cur.culture, approvedBy: cur.approvedBy || "", approvedAt: cur.approvedAt || "" }].slice(-20) : cur?.revisions || [];
      tx.set(ref, {
        kind: "culture", orderId, testId, testName: c.line.name, testVersion: 1, sampleId: c.sample?.id || cur?.sampleId || "", patientId: c.order.patientId, labNo: c.order.labNo, date: c.order.date,
        culture: entry, parameters: [], entered: {}, remarks: "", complete, flagged: 0, history, revisions, revision: wasApproved ? (cur.revision || 0) + 1 : cur?.revision || 0,
        status: "entered", verifiedBy: "", verifiedAt: "", approvedBy: "", approvedAt: "", updatedBy: req.user.uid, updatedAt: now, createdAt: cur?.createdAt || now, createdBy: cur?.createdBy || req.user.uid
      });
    });
    await audit(db, businessId, amend ? "culture_amended" : corrected ? "culture_corrected" : "culture_saved", req, role, { orderId, testId, organisms: entry.organisms.length, overrides: overrides.length });
    res.json({ success: true, complete, problem: problem || (entry.cultureResult === "Pending" ? "The culture result is still Pending." : ""), culture: entry, overrides });
  });
  router.post("/orders/:id/culture/:testId", limiter, verifyUser, guard("lab.results"), save(false));
  router.post("/orders/:id/culture/:testId/amend", limiter, verifyUser, guard("lab.approve"), save(true));
}

export { cultureReportContent };
