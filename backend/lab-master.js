/* =========================================================
   LABORATORY MASTER CATALOGUE AND PRICE LISTS (server side)

   Super Admin keeps ONE master catalogue in `labMaster/{code}` (closed to every browser by the rules; this API is the only door).
   A laboratory ADOPTS it into its own `lab_tests` (copying the definition, starting at the master price) and from then on owns its
   price: master price changes never touch a laboratory's price. A laboratory that edits an adopted test's parameters is "detached":
   a later sync leaves that test alone. Nothing is ever deleted and an adopted test is never overwritten without being asked.

   The master import is repeatable: the same code updates in place, an unchanged test is left as it is, a changed definition raises
   `version` and keeps the previous one in `labMaster/{code}/revisions`. Every run writes a reconciliation report.
========================================================= */
import { createHash } from "node:crypto";
import { prepareImport, listFields } from "../public/js/lab-catalogue-core.js";
import { validatePricing, adjustPrice, preparePriceRows } from "../public/js/lab-price-core.js";

const MASTER = "labMaster", REPORTS = "labMasterImports", SCAN = 3000, PAGE = 50;
const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const fail = (status, error) => Object.assign(new Error(error), { status });
const stable = v => Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v ?? null);
const DEFINITION = ["name", "category", "subcategory", "description", "collectionNote", "preparation", "method", "sampleType", "fasting", "turnaroundHours", "hsn", "parameters"];
export const definitionOf = value => Object.fromEntries(DEFINITION.map(k => [k, value[k] ?? (k === "parameters" ? [] : "")]));
export const hashOf = value => createHash("sha256").update(stable(definitionOf(value))).digest("hex").slice(0, 24);
/* Read-only listing screens (the Super Admin master list and summary, the parameter library, a laboratory's Price list status) read the
   whole master. They share one short-lived copy so that opening a screen or typing in a search box does not re-read hundreds of
   documents each time. Anything that PLANS a write (import, price change, apply, adopt) always reads fresh, and every write to the
   master or the formula registry drops the copy when it finishes. LAB_MASTER_CACHE_MS=0 turns it off. */
let masterCopy = { at: 0, docs: null };
export const invalidateMasterCache = () => { masterCopy = { at: 0, docs: null }; };
export async function loadMasterCached(db) {
  const ttl = Number(process.env.LAB_MASTER_CACHE_MS ?? 30_000);
  if (ttl > 0 && masterCopy.docs && Date.now() - masterCopy.at < ttl) return masterCopy.docs;
  const docs = (await db.collection(MASTER).limit(SCAN).get()).docs;
  if (ttl > 0) masterCopy = { at: Date.now(), docs };
  return docs;
}
const formulaCount = parameters => (parameters || []).filter(p => p.formula).length;
const chunks = (list, size) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };

const masterRow = (id, d) => ({ code: id, name: d.name, category: d.category || "", subcategory: d.subcategory || "", sampleType: d.sampleType, masterPrice: d.masterPrice, paramCount: d.paramCount || 0, formulaCount: d.formulaCount || 0, version: d.version || 1, sourceId: d.sourceId || "", active: d.active !== false });

/* ---------------- Super Admin side ---------------- */
export function mountMasterAdmin({ router, getFirestore, FieldValue, run, audit }) {
  const loadAll = async db => (await db.collection(MASTER).limit(SCAN).get()).docs;

  router.get("/lab-master", run(async (req, res) => {
    const db = getFirestore(), docs = await loadMasterCached(db);
    const cats = new Map(); let parameters = 0, formulas = 0, priced = 0, inactive = 0;
    for (const d of docs) { const x = d.data(); cats.set(x.category || "(none)", (cats.get(x.category || "(none)") || 0) + 1); parameters += x.paramCount || 0; formulas += x.formulaCount || 0; if (x.masterPrice > 0) priced++; if (x.active === false) inactive++; }
    const reports = (await db.collection(REPORTS).limit(200).get()).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.at || "").localeCompare(String(a.at || ""))).slice(0, 10);
    res.json({ success: true, totals: { tests: docs.length, categories: cats.size, parameters, formulas, priced, unpriced: docs.length - priced, inactive }, categories: [...cats.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)), imports: reports });
  }));

  router.get("/lab-master/tests", run(async (req, res) => {
    const db = getFirestore(), q = clean(req.query.q, 60).toLowerCase(), category = clean(req.query.category, 60), page = Math.max(0, parseInt(req.query.page, 10) || 0);
    let rows = (await loadMasterCached(db)).map(d => masterRow(d.id, d.data()));
    if (category) rows = rows.filter(r => r.category === category);
    if (q) rows = rows.filter(r => `${r.code} ${r.name} ${r.sourceId}`.toLowerCase().includes(q));
    rows.sort((a, b) => a.code.localeCompare(b.code));
    res.json({ success: true, total: rows.length, page, tests: rows.slice(page * PAGE, page * PAGE + PAGE) });
  }));

  router.get("/lab-master/tests/:code", run(async (req, res) => {
    const db = getFirestore(), snap = await db.doc(`${MASTER}/${clean(req.params.code, 12).toUpperCase()}`).get();
    if (!snap.exists) throw fail(404, "Master test not found.");
    const history = (await db.collection(`${MASTER}/${snap.id}/priceHistory`).limit(50).get()).docs.map(d => d.data()).sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
    res.json({ success: true, test: { code: snap.id, ...snap.data(), createdAt: undefined, updatedAt: undefined }, priceHistory: history });
  }));

  // Same shape the import accepts, so an export can be edited and imported back.
  router.get("/lab-master/export", run(async (req, res) => {
    const db = getFirestore();
    const rows = (await loadAll(db)).map(d => { const x = d.data(); return { name: x.name, code: d.id, price: x.masterPrice, category: x.category, subcategory: x.subcategory || "", description: x.description || "", collectionNote: x.collectionNote || "", preparation: x.preparation || "", method: x.method || "", sampleType: x.sampleType, turnaroundHours: x.turnaroundHours, gstPercent: x.gstPercent, fasting: x.fasting ? "yes" : "no", sourceId: x.sourceId || "", parameters: x.parameters || [] }; }).sort((a, b) => a.code.localeCompare(b.code));
    await audit(db, "lab_master_exported", req, { tests: rows.length });
    res.json({ success: true, total: rows.length, rows });
  }));

  router.post("/lab-master/import", run(async (req, res) => {
    const db = getFirestore(), body = req.body || {};
    const prepared = prepareImport(body.rows);
    if (!prepared.ok) throw fail(400, prepared.error);
    const source = clean(body.source, 60) || "import", updatePrices = body.updatePrices === true;
    const existing = new Map((await loadAll(db)).map(d => [d.id, d.data()]));
    const counts = { total: prepared.items.length, created: 0, updated: 0, unchanged: 0, priceChanged: 0, duplicates: 0, failed: 0 };
    const problems = [], plan = [];
    for (const item of prepared.items) {
      const raw = body.rows[item.row - 1] || {};
      if (!item.ok) {
        if (item.errors.some(e => /is used by row/.test(e))) counts.duplicates++; else counts.failed++;
        if (problems.length < 200) problems.push({ row: item.row, errors: item.errors });
        continue;
      }
      const code = item.value.code;
      if (!code) { counts.failed++; if (problems.length < 200) problems.push({ row: item.row, errors: ["A master test needs a code."] }); continue; }
      const sourceId = clean(raw.sourceId ?? raw.sourceid ?? raw.source_id, 40);
      const hash = hashOf(item.value), before = existing.get(code);
      if (!before) { counts.created++; plan.push({ kind: "create", code, value: item.value, hash, sourceId }); }
      else if (before.hash !== hash) { counts.updated++; plan.push({ kind: "update", code, value: item.value, hash, sourceId, before }); }
      else { counts.unchanged++; if (updatePrices && Number(before.masterPrice) !== Number(item.value.price)) { counts.priceChanged++; plan.push({ kind: "price", code, value: item.value, before }); } }
      if (before && before.hash !== hash && updatePrices && Number(before.masterPrice) !== Number(item.value.price)) counts.priceChanged++;
    }
    const report = { ...counts, dryRun: body.dryRun === true, updatePrices, source, at: new Date().toISOString(), by: req.user.uid, filename: clean(body.filename, 120) };
    if (body.dryRun === true) return res.json({ success: true, dryRun: true, ...counts, problems });
    if (counts.failed + counts.duplicates && body.skipInvalid !== true) throw fail(400, `${counts.failed + counts.duplicates} row(s) have problems. Fix them, or import only the valid rows.`);
    const now = FieldValue.serverTimestamp(), at = new Date().toISOString();
    for (const group of chunks(plan, 80)) {
      const batch = db.batch();
      for (const step of group) {
        const ref = db.doc(`${MASTER}/${step.code}`), v = step.value;
        if (step.kind === "price") {
          batch.set(ref, { masterPrice: v.price, updatedAt: now }, { merge: true });
          batch.set(db.collection(`${MASTER}/${step.code}/priceHistory`).doc(), { from: step.before.masterPrice, to: v.price, reason: `import ${source}`, by: req.user.uid, at });
          continue;
        }
        const doc = { ...definitionOf(v), code: step.code, masterPrice: v.price, gstPercent: v.gstPercent, active: v.active !== false, paramCount: v.parameters.length, formulaCount: formulaCount(v.parameters), hash: step.hash, source, updatedAt: now };
        if (step.sourceId) doc.sourceId = step.sourceId;
        if (step.kind === "create") {
          batch.set(ref, { ...doc, version: 1, createdAt: now });
          batch.set(db.collection(`${MASTER}/${step.code}/priceHistory`).doc(), { from: null, to: v.price, reason: `import ${source}`, by: req.user.uid, at });
        } else {
          const version = (Number(step.before.version) || 1) + 1;
          batch.set(db.doc(`${MASTER}/${step.code}/revisions/${step.before.version || 1}`), { ...definitionOf(step.before), hash: step.before.hash || "", archivedAt: at, archivedBy: req.user.uid });
          const priceMoves = updatePrices && Number(step.before.masterPrice) !== Number(v.price);
          batch.set(ref, { ...doc, version, ...(priceMoves ? { masterPrice: v.price } : { masterPrice: step.before.masterPrice }) }, { merge: true });
          if (priceMoves) batch.set(db.collection(`${MASTER}/${step.code}/priceHistory`).doc(), { from: step.before.masterPrice, to: v.price, reason: `import ${source}`, by: req.user.uid, at });
        }
      }
      await batch.commit();
    }
    const reportRef = db.collection(REPORTS).doc();
    await reportRef.set({ ...report, problems });
    await audit(db, "lab_master_imported", req, { created: counts.created, updated: counts.updated, unchanged: counts.unchanged, failed: counts.failed, duplicates: counts.duplicates, report: reportRef.id });
    res.json({ success: true, dryRun: false, ...counts, problems, reportId: reportRef.id });
  }));

  // Master price edit in bulk. Laboratories keep their own prices; only the list price moves.
  router.post("/lab-master/prices", run(async (req, res) => {
    const db = getFirestore(), body = req.body || {}, reason = clean(body.reason, 200);
    if (body.dryRun !== true && reason.length < 3) throw fail(400, "Enter the reason for the price change.");
    const category = clean(body.category, 60), codes = Array.isArray(body.codes) ? new Set(body.codes.map(c => clean(c, 12).toUpperCase())) : null;
    if (!category && !codes && body.all !== true) throw fail(400, "Choose a category, some codes, or all tests.");
    const changes = [];
    for (const d of await loadAll(db)) {
      const x = d.data();
      if (category && x.category !== category) continue;
      if (codes && !codes.has(d.id)) continue;
      const r = adjustPrice(x.masterPrice, body);
      if (!r.ok) throw fail(400, r.error);
      if (r.price !== Number(x.masterPrice)) changes.push({ code: d.id, from: Number(x.masterPrice), to: r.price });
    }
    if (body.dryRun === true) return res.json({ success: true, dryRun: true, changed: changes.length, sample: changes.slice(0, 10) });
    const now = FieldValue.serverTimestamp(), at = new Date().toISOString();
    for (const group of chunks(changes, 150)) {
      const batch = db.batch();
      for (const c of group) { batch.set(db.doc(`${MASTER}/${c.code}`), { masterPrice: c.to, updatedAt: now }, { merge: true }); batch.set(db.collection(`${MASTER}/${c.code}/priceHistory`).doc(), { from: c.from, to: c.to, reason, by: req.user.uid, at }); }
      await batch.commit();
    }
    await audit(db, "lab_master_prices_changed", req, { changed: changes.length, mode: body.mode, value: body.value, category, reason });
    res.json({ success: true, dryRun: false, changed: changes.length });
  }));

  router.post("/lab-master/tests/:code/active", run(async (req, res) => {
    const db = getFirestore(), ref = db.doc(`${MASTER}/${clean(req.params.code, 12).toUpperCase()}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, "Master test not found.");
    await ref.set({ active: req.body?.active !== false, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await audit(db, "lab_master_test_active", req, { code: snap.id, active: req.body?.active !== false });
    res.json({ success: true });
  }));
}

/* ---------------- laboratory side ---------------- */
export function mountLabPrices({ router, limiter, verifyUser, guard, run, audit, col, todayIST, FieldValue, testRefs }) {
  const PRICE_KEYS = ["price", "discountPercent", "offerPrice", "offerFrom", "offerTo", "emergencyPrice", "pendingPrice", "pendingFrom", "gstPercent", "active"];
  const priceRow = (id, d) => ({ id, code: d.code || "", name: d.name || "", category: d.category || "", masterCode: d.masterCode || "", masterPrice: d.masterPrice ?? null, price: d.price ?? 0, discountPercent: d.discountPercent ?? 0, offerPrice: d.offerPrice ?? null, offerFrom: d.offerFrom || "", offerTo: d.offerTo || "", emergencyPrice: d.emergencyPrice ?? null, pendingPrice: d.pendingPrice ?? null, pendingFrom: d.pendingFrom || "", gstPercent: d.gstPercent ?? 0, active: d.active !== false });
  const mineOf = async (db, businessId) => (await db.collection(col(businessId, "lab_tests")).limit(SCAN).get()).docs;
  const needReason = (body, dry) => { const r = clean(body.reason, 200); if (!dry && r.length < 3) throw fail(400, "Enter the reason for the price change."); return r; };
  const same = (a, b) => (a ?? null) === (b ?? null) || (a === "" && (b === null || b === undefined)) || (b === "" && (a === null || a === undefined));

  async function commit(db, businessId, req, role, changes, reason, source) {
    const now = FieldValue.serverTimestamp(), at = new Date().toISOString();
    for (const group of chunks(changes, 200)) {
      const batch = db.batch();
      for (const c of group) {
        batch.set(db.doc(`${col(businessId, "lab_tests")}/${c.id}`), { ...c.set, priceUpdatedAt: now }, { merge: true });
        batch.set(db.collection(col(businessId, "lab_pricehistory")).doc(), { testId: c.id, code: c.code, name: c.name, changes: c.diff, reason, source, by: req.user.uid, at });
      }
      await batch.commit();
    }
    await audit(db, businessId, "prices_changed", req, role, { changed: changes.length, source, reason });
  }
  const beforeOf = (before, k) => k === "active" ? before.active !== false : k === "discountPercent" ? Number(before.discountPercent) || 0 : (before[k] ?? null);
  const diffOf = (before, set) => { const diff = {}; for (const k of Object.keys(set)) if (!same(beforeOf(before, k), set[k])) diff[k] = { from: beforeOf(before, k), to: set[k] }; return diff; };

  router.get("/prices", limiter, verifyUser, guard("lab.manage", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId } = req.ctx;
    const rows = (await mineOf(db, businessId)).map(d => priceRow(d.id, d.data())).sort((a, b) => a.name.localeCompare(b.name));
    res.json({ success: true, total: rows.length, rows });
  }));

  // Edit by code. A dry run changes nothing and reports what would change and what is unknown.
  router.post("/prices/apply", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, body = req.body || {}, dry = body.dryRun === true;
    const reason = needReason(body, dry);
    const prepared = preparePriceRows(body.rows);
    if (!prepared.ok) throw fail(400, prepared.error);
    const mine = new Map((await mineOf(db, businessId)).filter(d => d.data().code).map(d => [d.data().code, d]));
    const changes = [], unknown = [];
    let unchanged = 0;
    for (const item of prepared.items.filter(i => i.ok)) {
      const doc = mine.get(item.code);
      if (!doc) { unknown.push(item.code); continue; }
      const before = doc.data(), set = {};
      for (const k of PRICE_KEYS) if (k in item.value) set[k] = item.value[k];
      const diff = diffOf(before, set);
      if (!Object.keys(diff).length) { unchanged++; continue; }
      changes.push({ id: doc.id, code: item.code, name: before.name, set: Object.fromEntries(Object.keys(diff).map(k => [k, set[k]])), diff });
    }
    const summary = { total: prepared.items.length, valid: prepared.valid, invalid: prepared.invalid, changed: changes.length, unchanged, unknown: unknown.length, unknownCodes: unknown.slice(0, 20) };
    const problems = prepared.items.filter(i => !i.ok).slice(0, 50).map(i => ({ row: i.row, errors: i.errors }));
    if (dry) return res.json({ success: true, dryRun: true, ...summary, problems });
    if (prepared.invalid && body.skipInvalid !== true) throw fail(400, `${prepared.invalid} row(s) have problems. Fix them, or apply only the valid rows.`);
    await commit(db, businessId, req, role, changes, reason, "file");
    res.json({ success: true, dryRun: false, ...summary, problems });
  }));

  // Move many prices at once: by percent, by a rupee amount, or to one price; for a category, some codes, or everything.
  router.post("/prices/bulk", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, body = req.body || {}, dry = body.dryRun === true;
    const reason = needReason(body, dry);
    const category = clean(body.category, 60), codes = Array.isArray(body.codes) ? new Set(body.codes.map(c => clean(c, 12).toUpperCase())) : null;
    if (!category && !codes && body.all !== true) throw fail(400, "Choose a category, some codes, or all tests.");
    const changes = [];
    for (const d of await mineOf(db, businessId)) {
      const x = d.data();
      if (category && x.category !== category) continue;
      if (codes && !codes.has(x.code)) continue;
      const r = adjustPrice(x.price, body);
      if (!r.ok) throw fail(400, r.error);
      if (r.price !== Number(x.price)) changes.push({ id: d.id, code: x.code || "", name: x.name, set: { price: r.price }, diff: { price: { from: x.price ?? null, to: r.price } } });
    }
    if (dry) return res.json({ success: true, dryRun: true, changed: changes.length, sample: changes.slice(0, 10).map(c => ({ code: c.code, name: c.name, from: c.diff.price.from, to: c.diff.price.to })) });
    await commit(db, businessId, req, role, changes, reason, "bulk");
    res.json({ success: true, dryRun: false, changed: changes.length });
  }));

  // Put every adopted test back on its master price (a price reset, recorded like any other change).
  router.post("/prices/reset-to-master", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, body = req.body || {}, dry = body.dryRun === true;
    const reason = needReason(body, dry);
    const changes = [];
    for (const d of await mineOf(db, businessId)) {
      const x = d.data();
      if (x.masterCode && x.masterPrice !== undefined && Number(x.price) !== Number(x.masterPrice)) changes.push({ id: d.id, code: x.code || "", name: x.name, set: { price: x.masterPrice }, diff: { price: { from: x.price ?? null, to: x.masterPrice } } });
    }
    if (dry) return res.json({ success: true, dryRun: true, changed: changes.length });
    await commit(db, businessId, req, role, changes, reason, "master-reset");
    res.json({ success: true, dryRun: false, changed: changes.length });
  }));

  router.get("/prices/history", limiter, verifyUser, guard("lab.manage", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId } = req.ctx, code = clean(req.query.code, 12).toUpperCase();
    let q = db.collection(col(businessId, "lab_pricehistory"));
    if (code) q = q.where("code", "==", code);
    const rows = (await q.limit(500).get()).docs.map(d => d.data()).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 100);
    res.json({ success: true, history: rows });
  }));

  /* ----- adopt the master catalogue ----- */
  const labView = async (db, businessId, fresh = true) => {
    const [masters, mine] = await Promise.all([fresh ? db.collection(MASTER).limit(SCAN).get().then(r => r.docs) : loadMasterCached(db), mineOf(db, businessId)]);
    return { masters: masters.filter(d => d.data().active !== false), mine };
  };
  router.get("/master/status", limiter, verifyUser, guard("lab.manage", { keepReadable: true }), run(async (req, res) => {
    const { db, businessId } = req.ctx, { masters, mine } = await labView(db, businessId, false);
    const byMaster = new Map(mine.filter(d => d.data().masterCode).map(d => [d.data().masterCode, d.data()]));
    const own = new Set(mine.filter(d => d.data().code && !d.data().masterCode).map(d => d.data().code));
    let missing = 0, conflicts = 0, outdated = 0, detached = 0;
    for (const m of masters) {
      const mineDoc = byMaster.get(m.id);
      if (!mineDoc) { if (own.has(m.id)) conflicts++; else missing++; }
      else if (mineDoc.masterDetached) detached++;
      else if ((mineDoc.masterVersion || 0) < (m.data().version || 1)) outdated++;
    }
    const cats = [...new Set(masters.map(m => m.data().category || "").filter(Boolean))].sort();
    res.json({ success: true, master: masters.length, adopted: byMaster.size, missing, conflicts, outdated, detached, categories: cats });
  }));

  router.post("/master/adopt", limiter, verifyUser, guard("lab.manage"), run(async (req, res) => {
    const { db, businessId, role } = req.ctx, body = req.body || {}, dry = body.dryRun === true, sync = body.mode === "sync";
    const cats = Array.isArray(body.categories) && body.categories.length ? new Set(body.categories.map(c => clean(c, 60))) : null;
    const { masters, mine } = await labView(db, businessId);
    const byMaster = new Map(mine.filter(d => d.data().masterCode).map(d => [d.data().masterCode, d]));
    const own = new Set(mine.filter(d => d.data().code && !d.data().masterCode).map(d => d.data().code));
    const create = [], update = [], tally = { conflicts: 0, detached: 0, current: 0 };
    for (const m of masters) {
      const x = m.data();
      if (cats && !cats.has(x.category || "")) continue;
      const mineDoc = byMaster.get(m.id);
      if (!mineDoc) { if (own.has(m.id)) tally.conflicts++; else create.push(m); }
      else if (!sync) tally.current++;
      else if (mineDoc.data().masterDetached) tally.detached++;
      else if ((mineDoc.data().masterVersion || 0) < (x.version || 1)) update.push({ master: m, mine: mineDoc }); else tally.current++;
    }
    const summary = { willAdd: create.length, willSync: update.length, ...tally };
    if (dry) return res.json({ success: true, dryRun: true, ...summary });
    const now = FieldValue.serverTimestamp(), valueOf = x => ({ name: x.name, code: x.code, price: x.masterPrice, sampleType: x.sampleType, gstPercent: x.gstPercent || 0, turnaroundHours: x.turnaroundHours, fasting: x.fasting === true, hsn: x.hsn, active: true, category: x.category, subcategory: x.subcategory, description: x.description, collectionNote: x.collectionNote, preparation: x.preparation, method: x.method, parameters: x.parameters || [] });
    for (const group of chunks(create, 100)) {
      const batch = db.batch();
      for (const m of group) {
        const x = m.data(), ref = db.collection(col(businessId, "lab_tests")).doc(), refs = testRefs(db, businessId, ref.id);
        batch.set(refs.list, { ...listFields(valueOf(x)), masterCode: m.id, masterPrice: x.masterPrice, masterVersion: x.version || 1, version: 1, createdAt: now, updatedAt: now });
        batch.set(refs.def, { parameters: x.parameters || [], version: 1, createdAt: now, updatedAt: now, updatedBy: req.user.uid });
      }
      await batch.commit();
    }
    for (const group of chunks(update, 100)) {
      const defs = await Promise.all(group.map(u => testRefs(db, businessId, u.mine.id).def.get()));
      const batch = db.batch();
      group.forEach((u, i) => {
        const x = u.master.data(), refs = testRefs(db, businessId, u.mine.id), version = (defs[i].exists ? Number(defs[i].data().version) || 1 : 1) + 1;
        const { price, gstPercent, active, ...definition } = listFields(valueOf(x));       // the laboratory keeps its own price, GST and on/off choice
        batch.set(refs.list, { ...definition, masterPrice: x.masterPrice, masterVersion: x.version || 1, version, updatedAt: now }, { merge: true });
        batch.set(refs.def, { parameters: x.parameters || [], version, updatedAt: now, updatedBy: req.user.uid }, { merge: true });
      });
      await batch.commit();
    }
    await audit(db, businessId, "master_adopted", req, role, { added: create.length, synced: update.length, mode: sync ? "sync" : "missing" });
    res.json({ success: true, dryRun: false, ...summary });
  }));
}
