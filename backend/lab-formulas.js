/* =========================================================
   LABORATORY FORMULA REGISTRY (Super Admin API)

   `labFormulas/{id}` holds one line per formula (name, latest version, latest validated version); each version is an immutable
   document in `labFormulas/{id}/versions/{n}`. A change is always a NEW version; only its status may change afterwards
   (draft | source_verified -> validated -> retired). Only a validated version can be applied to master catalogue tests, and an
   import never touches a formula that already has a validated version. Closed to every browser by the rules.
========================================================= */
import { createHash } from "node:crypto";
import { validateFormulaDef, canValidate, runExamples, mapExpression, FORMULA_STATUSES } from "../public/js/lab-formula-registry-core.js";
import { parseFormula, evaluate, refOf, checkFormulas } from "../public/js/lab-formula.js";
import { validateTestDefinition } from "../public/js/lab-catalogue-core.js";
import { definitionOf, hashOf } from "./lab-master.js";

const FORMULAS = "labFormulas", MASTER = "labMaster", SCAN = 3000;
const clean = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const fail = (status, error) => Object.assign(new Error(error), { status });
const stable = v => Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v ?? null);
const defHash = def => createHash("sha256").update(stable(def)).digest("hex").slice(0, 24);
const short = code => String(code).slice(0, 16).replace(/_+$/, "");
const norm = name => String(name || "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const chunks = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };
const lineOf = (id, d) => ({ id, name: d.name, panel: d.panel || "", outputCode: d.outputCode, outputUnit: d.outputUnit || "", latest: d.latest, latestStatus: d.latestStatus, latestValidated: d.latestValidated ?? null, executable: d.executable === true, updatedAt: d.updatedAtIso || "" });

export function mountFormulaAdmin({ router, getFirestore, FieldValue, run, audit }) {
  const versionRef = (db, id, n) => db.doc(`${FORMULAS}/${id}/versions/${n}`);
  const versionsOf = async (db, id) => (await db.collection(`${FORMULAS}/${id}/versions`).limit(200).get()).docs.map(d => ({ version: Number(d.id), ...d.data() })).sort((a, b) => b.version - a.version);
  const idOf = req => clean(req.params.id, 60).toUpperCase();
  const load = async (db, id) => { const snap = await db.doc(`${FORMULAS}/${id}`).get(); if (!snap.exists) throw fail(404, "Formula not found."); return snap.data(); };
  const loadVersion = async (db, id, n) => { const snap = await versionRef(db, id, n).get(); if (!snap.exists) throw fail(404, "That version does not exist."); return snap.data(); };
  const summarise = (def, version, status) => ({ name: def.name, panel: def.panel, outputCode: def.outputCode, outputUnit: def.outputUnit, executable: def.executable, latest: version, latestStatus: status });

  router.get("/lab-formulas", run(async (req, res) => {
    const db = getFirestore(), q = clean(req.query.q, 60).toLowerCase(), status = clean(req.query.status, 20);
    let rows = (await db.collection(FORMULAS).limit(SCAN).get()).docs.map(d => lineOf(d.id, d.data()));
    const totals = { formulas: rows.length, executable: rows.filter(r => r.executable).length, validated: rows.filter(r => r.latestValidated).length };
    const byStatus = {}; for (const r of rows) byStatus[r.latestStatus] = (byStatus[r.latestStatus] || 0) + 1;
    if (status) rows = rows.filter(r => r.latestStatus === status);
    if (q) rows = rows.filter(r => `${r.id} ${r.name} ${r.outputCode} ${r.panel}`.toLowerCase().includes(q));
    rows.sort((a, b) => a.id.localeCompare(b.id));
    res.json({ success: true, totals, byStatus, formulas: rows });
  }));

  router.get("/lab-formulas/:id", run(async (req, res) => {
    const db = getFirestore(), id = idOf(req), line = await load(db, id), versions = await versionsOf(db, id);
    const withChecks = versions.map(v => ({ ...v, examplesCheck: v.expression ? runExamples(v) : null, createdAt: undefined, updatedAt: undefined }));
    res.json({ success: true, formula: lineOf(id, line), versions: withChecks });
  }));

  // Try an expression with sample inputs. Nothing is saved.
  router.post("/lab-formulas/evaluate", run(async (req, res) => {
    const body = req.body || {};
    let tree; try { tree = parseFormula(String(body.expression || "")); } catch (e) { return res.json({ success: true, ok: false, reason: e.message }); }
    const values = {}; for (const [k, v] of Object.entries(body.inputs || {})) values[String(k).toUpperCase()] = v;
    const age = body.context?.ageYears;
    const r = evaluate(tree, values, { sex: String(body.context?.sex || "").toLowerCase(), ageDays: age === undefined || age === "" ? undefined : Math.round(Number(age) * 365.25) });
    res.json({ success: true, ...r });
  }));

  async function writeVersion(db, req, id, number, def, status, extra = {}) {
    const now = FieldValue.serverTimestamp(), at = new Date().toISOString();
    const doc = { ...def, version: number, status, hash: defHash(def), createdBy: req.user.uid, createdAtIso: at, ...extra };
    const prior = (await db.doc(`${FORMULAS}/${id}`).get()).data() || {};
    const batch = db.batch();
    batch.set(versionRef(db, id, number), { ...doc, createdAt: now });
    batch.set(db.doc(`${FORMULAS}/${id}`), { ...summarise(def, number, status), latestValidated: prior.latestValidated ?? null, updatedAt: now, updatedAtIso: at, ...(prior.createdAt ? {} : { createdAt: now }) }, { merge: true });
    await batch.commit();
  }

  router.post("/lab-formulas", run(async (req, res) => {
    const db = getFirestore(), checked = validateFormulaDef(req.body);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    const id = checked.value.id;
    if ((await db.doc(`${FORMULAS}/${id}`).get()).exists) throw fail(409, "A formula with this id already exists. Revise it instead.");
    await writeVersion(db, req, id, 1, checked.value, "draft", { changeNote: clean(req.body.changeNote, 200) || "created" });
    await audit(db, "lab_formula_created", req, { id });
    res.status(201).json({ success: true, id, version: 1 });
  }));

  // A change is a new version. The earlier version, validated or not, is kept exactly as it was.
  router.post("/lab-formulas/:id/revise", run(async (req, res) => {
    const db = getFirestore(), id = idOf(req), line = await load(db, id);
    const changeNote = clean(req.body?.changeNote, 200);
    if (changeNote.length < 3) throw fail(400, "Say what changed and why (change note).");
    const prior = await loadVersion(db, id, line.latest);
    const merged = { ...definitionFields(prior), ...(req.body?.changes || {}), id };
    const checked = validateFormulaDef(merged);
    if (!checked.ok) throw fail(400, checked.errors[0]);
    if (defHash(definitionFields(checked.value)) === defHash(definitionFields(prior))) throw fail(400, "Nothing changed.");
    const number = (Number(line.latest) || 1) + 1;
    await writeVersion(db, req, id, number, checked.value, "draft", { changeNote });
    await audit(db, "lab_formula_revised", req, { id, version: number, changeNote });
    res.status(201).json({ success: true, id, version: number });
  }));

  router.post("/lab-formulas/:id/versions/:n/validate", run(async (req, res) => {
    const db = getFirestore(), id = idOf(req), n = Number(req.params.n), line = await load(db, id), v = await loadVersion(db, id, n);
    const by = clean(req.body?.validatedBy, 100);
    if (by.length < 3) throw fail(400, "Enter the name of the qualified person who validated this formula.");
    const ok = canValidate(v, v.status);
    if (!ok.ok) throw fail(400, ok.error);
    const at = new Date().toISOString();
    await db.doc(`${FORMULAS}/${id}/versions/${n}`).set({ status: "validated", validatedBy: by, validatedRole: clean(req.body?.validatedRole, 80), validationNote: clean(req.body?.note, 300), validatedAtIso: at, validatedByUid: req.user.uid }, { merge: true });
    await db.doc(`${FORMULAS}/${id}`).set({ latestValidated: Math.max(Number(line.latestValidated) || 0, n), ...(Number(line.latest) === n ? { latestStatus: "validated" } : {}), updatedAtIso: at }, { merge: true });
    await audit(db, "lab_formula_validated", req, { id, version: n, validatedBy: by });
    res.json({ success: true });
  }));

  router.post("/lab-formulas/:id/versions/:n/retire", run(async (req, res) => {
    const db = getFirestore(), id = idOf(req), n = Number(req.params.n), line = await load(db, id), v = await loadVersion(db, id, n);
    const reason = clean(req.body?.reason, 200);
    if (reason.length < 3) throw fail(400, "Enter the reason for retiring this version.");
    if (v.status === "retired") throw fail(400, "Already retired.");
    const at = new Date().toISOString();
    await db.doc(`${FORMULAS}/${id}/versions/${n}`).set({ status: "retired", retiredReason: reason, retiredAtIso: at, retiredByUid: req.user.uid }, { merge: true });
    const all = await versionsOf(db, id);
    const stillValid = all.filter(x => x.version !== n && x.status === "validated").map(x => x.version);
    await db.doc(`${FORMULAS}/${id}`).set({ latestValidated: stillValid.length ? Math.max(...stillValid) : null, ...(Number(line.latest) === n ? { latestStatus: "retired" } : {}), updatedAtIso: at }, { merge: true });
    await audit(db, "lab_formula_retired", req, { id, version: n, reason });
    res.json({ success: true });
  }));

  // Bring formulas in from a file. Each enters as `source_verified` (never validated), a new id is created, an unchanged one is left,
  // a changed one becomes a new version, and a formula that already has a validated version is NEVER touched (reported as a conflict).
  router.post("/lab-formulas/import", run(async (req, res) => {
    const db = getFirestore(), rows = req.body?.rows, dry = req.body?.dryRun === true;
    if (!Array.isArray(rows) || !rows.length) throw fail(400, "The file has no formulas.");
    if (rows.length > 300) throw fail(400, "Import at most 300 formulas at a time.");
    const counts = { total: rows.length, created: 0, newVersion: 0, unchanged: 0, conflicts: 0, failed: 0, duplicates: 0 }, problems = [], plan = [], seen = new Set();
    const existing = new Map((await db.collection(FORMULAS).limit(SCAN).get()).docs.map(d => [d.id, d.data()]));
    for (const [i, raw] of rows.entries()) {
      const c = validateFormulaDef(raw);
      if (!c.ok) { counts.failed++; if (problems.length < 100) problems.push({ row: i + 1, id: raw?.id || "", errors: c.errors }); continue; }
      if (seen.has(c.value.id)) { counts.duplicates++; if (problems.length < 100) problems.push({ row: i + 1, id: c.value.id, errors: ["Duplicate id in the file."] }); continue; }
      seen.add(c.value.id);
      const line = existing.get(c.value.id);
      if (!line) { counts.created++; plan.push({ kind: "create", def: c.value }); continue; }
      if (line.latestValidated) { counts.conflicts++; if (problems.length < 100) problems.push({ row: i + 1, id: c.value.id, errors: ["This formula already has a validated version; an import does not change it. Use Revise."] }); continue; }
      const prior = await loadVersion(db, c.value.id, line.latest);
      if (defHash(definitionFields(prior)) === defHash(definitionFields(c.value))) counts.unchanged++; else { counts.newVersion++; plan.push({ kind: "revise", def: c.value, next: (Number(line.latest) || 1) + 1 }); }
    }
    if (dry) return res.json({ success: true, dryRun: true, ...counts, problems });
    if (counts.failed + counts.duplicates && req.body.skipInvalid !== true) throw fail(400, `${counts.failed + counts.duplicates} formula(s) have problems. Fix them, or import only the valid ones.`);
    const source = clean(req.body.source, 60) || "import";
    for (const step of plan) await writeVersion(db, req, step.def.id, step.kind === "create" ? 1 : step.next, step.def, "source_verified", { changeNote: `imported from ${source}` });
    await audit(db, "lab_formulas_imported", req, { created: counts.created, newVersion: counts.newVersion, unchanged: counts.unchanged, conflicts: counts.conflicts, failed: counts.failed, source });
    res.json({ success: true, dryRun: false, ...counts, problems });
  }));

  // Put a VALIDATED version onto master catalogue tests: the test's output parameter gets the expression (inputs renamed to that
  // test's own parameter codes), the precision and the formula id and version. Nothing is created: a test without the output
  // parameter or with a missing input is skipped and reported. A parameter that already has a different formula is left unless told to replace.
  router.post("/lab-formulas/:id/versions/:n/apply", run(async (req, res) => {
    const db = getFirestore(), id = idOf(req), n = Number(req.params.n), body = req.body || {}, dry = body.dryRun === true;
    const v = await loadVersion(db, id, n);
    if (v.status !== "validated") throw fail(400, "Only a validated version can be applied. Validate it first.");
    if (!v.expression) throw fail(400, "This formula has no executable expression.");
    const only = Array.isArray(body.testCodes) && body.testCodes.length ? new Set(body.testCodes.map(c => clean(c, 12).toUpperCase())) : null;
    const results = [], tally = { willApply: 0, unchanged: 0, skipped: 0 }, writes = [];
    const find = (params, code, aliases = []) => {
      const wanted = [code, ...aliases];
      const hits = params.filter(p => wanted.some(w => refOf(p.code) === w || short(w) === refOf(p.code) || norm(p.name) === w));
      return hits.length === 1 ? hits[0] : hits.length > 1 ? "ambiguous" : null;
    };
    for (const doc of (await db.collection(MASTER).limit(SCAN).get()).docs) {
      const t = doc.data();
      if (only && !only.has(doc.id)) continue;
      const params = t.parameters || [];
      const out = find(params, v.outputCode, [...(v.outputAliases || []), ...(body.aliases?.[v.outputCode] ? [String(body.aliases[v.outputCode]).toUpperCase()] : [])]);
      if (!out) continue;                                                           // the test has no such output: not a candidate, not reported
      const skip = reason => { tally.skipped++; if (results.length < 200) results.push({ code: doc.id, name: t.name, status: "skipped", reason }); };
      if (out === "ambiguous") { skip("more than one parameter matches the output"); continue; }
      if (out.kind !== "number") { skip(`${out.name} is not a number parameter`); continue; }
      const mapping = {}, missing = [];
      for (const inp of v.inputs) {
        const extra = body.aliases?.[inp.code] ? [String(body.aliases[inp.code]).toUpperCase()] : [];
        const hit = find(params, inp.code, [...(inp.aliases || []), ...extra]);
        if (!hit || hit === "ambiguous") missing.push(inp.code); else mapping[inp.code] = refOf(hit.code);
      }
      if (missing.length) { skip(`no matching parameter for ${missing.join(", ")}`); continue; }
      if (Object.values(mapping).includes(refOf(out.code))) { skip("the output would depend on itself"); continue; }
      const formula = mapExpression(v.expression, mapping);
      if (out.formula && out.formulaId === id && Number(out.formulaVersion) === n && out.formula === formula) { tally.unchanged++; continue; }
      if (out.formula && !(out.formulaId === id) && body.replace !== true) { skip("the parameter already has a different formula (tick replace to overwrite)"); continue; }
      const next = params.map(p => p === out ? { ...p, kind: "number", formula, formulaId: id, formulaVersion: n, decimals: v.precision } : p);
      const checked = validateTestDefinition({ ...t, code: doc.id, price: t.masterPrice, parameters: next });
      if (!checked.ok) { skip(checked.errors[0]); continue; }
      tally.willApply++; if (results.length < 200) results.push({ code: doc.id, name: t.name, status: "apply", output: out.code, mapping });
      writes.push({ doc, t, parameters: checked.value.parameters });
    }
    if (dry) return res.json({ success: true, dryRun: true, ...tally, results });
    const now = FieldValue.serverTimestamp(), at = new Date().toISOString();
    for (const group of chunks(writes, 60)) {
      const batch = db.batch();
      for (const w of group) {
        const version = (Number(w.t.version) || 1) + 1, def = { ...definitionOf(w.t), parameters: w.parameters };
        batch.set(db.doc(`${MASTER}/${w.doc.id}/revisions/${w.t.version || 1}`), { ...definitionOf(w.t), hash: w.t.hash || "", archivedAt: at, archivedBy: req.user.uid, reason: `formula ${id} v${n} applied` });
        batch.set(w.doc.ref ?? db.doc(`${MASTER}/${w.doc.id}`), { parameters: w.parameters, paramCount: w.parameters.length, formulaCount: w.parameters.filter(p => p.formula).length, hash: hashOf(def), version, updatedAt: now }, { merge: true });
      }
      await batch.commit();
    }
    await audit(db, "lab_formula_applied", req, { id, version: n, tests: writes.length });
    res.json({ success: true, dryRun: false, ...tally, results });
  }));
}

const definitionFields = v => ({ id: v.id, name: v.name, panel: v.panel, outputCode: v.outputCode, outputAliases: v.outputAliases || [], outputUnit: v.outputUnit, precision: v.precision, inputs: v.inputs, expression: v.expression, formulaText: v.formulaText, conditions: v.conditions, population: v.population, referenceNote: v.referenceNote, interpretation: v.interpretation, validationRules: v.validationRules, limitations: v.limitations, sourceRef: v.sourceRef, examples: v.examples });
export { FORMULA_STATUSES };
