/* =========================================================
   LABORATORY MASTER DATA (Super Admin API): edit one master test, rename a category, a parameter library to spot
   inconsistent units, and how many laboratories use a test. Same rules as the import: a changed definition is a NEW master
   version and the previous one is kept in `labMaster/{code}/revisions`. A laboratory is never changed by an edit here: it
   receives a new definition only when it presses "Update definitions from master" (and a detached test is left alone).
   Prices are not edited here (see master prices). Nothing is deleted.
========================================================= */
import { validateTestDefinition } from "../public/js/lab-catalogue-core.js";
import { definitionOf, hashOf } from "./lab-master.js";

const MASTER = "labMaster", SCAN = 3000, LABS_CAP = 200;
const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const fail = (status, error) => Object.assign(new Error(error), { status });
const EDITABLE = ["name", "category", "subcategory", "description", "collectionNote", "preparation", "method", "sampleType", "fasting", "turnaroundHours", "hsn", "gstPercent", "parameters"];
const formulaCount = parameters => (parameters || []).filter(p => p.formula).length;

export function mountMasterDataAdmin({ router, getFirestore, FieldValue, run, audit, isLab }) {
  /** Validate the edited test the way a lab edit or an import would, then return the new document fields (or throw). */
  function applyChanges(code, before, changes) {
    const merged = { ...before, ...Object.fromEntries(EDITABLE.filter(k => changes[k] !== undefined).map(k => [k, changes[k]])), code, price: before.masterPrice };
    const checked = validateTestDefinition(merged);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const v = checked.value;
    return { value: v, hash: hashOf(v), fields: { ...definitionOf(v), gstPercent: v.gstPercent, paramCount: v.parameters.length, formulaCount: formulaCount(v.parameters) } };
  }
  const writeRevision = (db, batch, code, before, req, reason, at) => batch.set(db.doc(`${MASTER}/${code}/revisions/${before.version || 1}`), { ...definitionOf(before), hash: before.hash || "", archivedAt: at, archivedBy: req.user.uid, reason });

  router.post("/lab-master/tests/:code/definition", run(async (req, res) => {
    const db = getFirestore(), code = clean(req.params.code, 12).toUpperCase(), ref = db.doc(`${MASTER}/${code}`), snap = await ref.get();
    if (!snap.exists) throw fail(404, "Master test not found.");
    const note = clean(req.body?.changeNote, 200);
    if (note.length < 3) throw fail(400, "Say what changed and why (change note).");
    const before = snap.data(), next = applyChanges(code, before, req.body?.changes || {});
    if (next.hash === (before.hash || hashOf(before))) throw fail(400, "Nothing changed.");
    const at = new Date().toISOString(), version = (Number(before.version) || 1) + 1, batch = db.batch();
    writeRevision(db, batch, code, before, req, note, at);
    batch.set(ref, { ...next.fields, hash: next.hash, version, source: "edited", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    await batch.commit();
    await audit(db, "lab_master_test_edited", req, { code, version, changeNote: note });
    res.json({ success: true, version });
  }));

  // Rename (or merge into an existing) category for every master test in it.
  router.post("/lab-master/categories/rename", run(async (req, res) => {
    const db = getFirestore(), from = clean(req.body?.from, 60), to = clean(req.body?.to, 60), dry = req.body?.dryRun === true;
    if (!from) throw fail(400, "Choose the category to rename.");
    if (to.length < 2) throw fail(400, "Enter the new category name.");
    if (from === to) throw fail(400, "The new name is the same as the old one.");
    const docs = (await db.collection(MASTER).limit(SCAN).get()).docs.filter(d => (d.data().category || "") === from);
    const merging = (await db.collection(MASTER).limit(SCAN).get()).docs.some(d => (d.data().category || "") === to);
    if (dry) return res.json({ success: true, dryRun: true, tests: docs.length, merging });
    if (!docs.length) throw fail(404, "No master tests are in that category.");
    const at = new Date().toISOString();
    for (let i = 0; i < docs.length; i += 80) {
      const batch = db.batch();
      for (const d of docs.slice(i, i + 80)) {
        const before = d.data(), next = applyChanges(d.id, before, { category: to });
        writeRevision(db, batch, d.id, before, req, `category ${from} to ${to}`, at);
        batch.set(d.ref ?? db.doc(`${MASTER}/${d.id}`), { ...next.fields, hash: next.hash, version: (Number(before.version) || 1) + 1, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      }
      await batch.commit();
    }
    await audit(db, "lab_master_category_renamed", req, { from, to, tests: docs.length });
    res.json({ success: true, dryRun: false, tests: docs.length, merging });
  }));

  // One row per parameter name across the master: how many tests use it, which units and which test codes. Differing units for
  // the same parameter are flagged so they can be fixed (a unit is never changed automatically).
  router.get("/lab-master/parameters", run(async (req, res) => {
    const db = getFirestore(), q = clean(req.query.q, 60).toLowerCase(), onlyMixed = req.query.mixedUnits === "1";
    const map = new Map();
    for (const d of (await db.collection(MASTER).limit(SCAN).get()).docs) {
      for (const p of d.data().parameters || []) {
        const key = String(p.name || "").trim().toLowerCase(); if (!key) continue;
        const row = map.get(key) || { name: p.name, tests: 0, units: {}, kinds: new Set(), withRanges: 0, withFormula: 0, examples: [] };
        row.tests++; row.units[p.unit || ""] = (row.units[p.unit || ""] || 0) + 1; row.kinds.add(p.kind);
        if ((p.ranges || []).length) row.withRanges++; if (p.formula) row.withFormula++;
        if (row.examples.length < 3) row.examples.push(d.id);
        map.set(key, row);
      }
    }
    let rows = [...map.values()].map(r => ({ name: r.name, tests: r.tests, units: Object.entries(r.units).map(([unit, count]) => ({ unit, count })).sort((a, b) => b.count - a.count), mixedUnits: Object.keys(r.units).length > 1, kinds: [...r.kinds], withRanges: r.withRanges, withFormula: r.withFormula, examples: r.examples }));
    const totals = { parameters: rows.length, mixedUnits: rows.filter(r => r.mixedUnits).length };
    if (q) rows = rows.filter(r => r.name.toLowerCase().includes(q));
    if (onlyMixed) rows = rows.filter(r => r.mixedUnits);
    rows.sort((a, b) => b.tests - a.tests || a.name.localeCompare(b.name));
    res.json({ success: true, totals, total: rows.length, parameters: rows.slice(0, 200) });
  }));

  // How many laboratories have adopted this master test (counts only; capped, and says so).
  router.get("/lab-master/tests/:code/usage", run(async (req, res) => {
    const db = getFirestore(), code = clean(req.params.code, 12).toUpperCase();
    const labs = (await db.collection("restaurants").limit(SCAN).get()).docs.filter(d => isLab(d.data())).slice(0, LABS_CAP);
    let adopted = 0, detached = 0;
    for (const lab of labs) {
      const mine = (await db.collection(`restaurants/${lab.id}/lab_tests`).where("masterCode", "==", code).limit(1).get()).docs[0];
      if (mine) { adopted++; if (mine.data().masterDetached) detached++; }
    }
    res.json({ success: true, labsChecked: labs.length, adopted, detached });
  }));
}
