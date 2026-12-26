/* Static security and performance audit of the laboratory module. These read source files, so a later change that weakens
   an invariant fails CI instead of relying on someone remembering the rule. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../", import.meta.url).pathname;
const read = p => readFileSync(join(root, p), "utf8");
const walk = (dir, out = []) => { for (const n of readdirSync(join(root, dir))) { if (n === "node_modules" || n.startsWith(".")) continue; const rel = `${dir}/${n}`; statSync(join(root, rel)).isDirectory() ? walk(rel, out) : out.push(rel); } return out; };
const lab = read("backend/lab.js");
const routes = [...lab.matchAll(/router\.(get|post|put|patch|delete)\(\s*"([^"]+)"([^\n]*)/g)].map(m => ({ method: m[1], path: m[2], line: m[3] }));

test("every laboratory route is rate limited and requires sign-in; only the public report check does not", () => {
  assert.ok(routes.length >= 35, `found ${routes.length} routes`);
  const open = routes.filter(r => !/verifyUser/.test(r.line));
  assert.deepEqual(open.map(r => r.path), ["/:token"], "the only unauthenticated route is the QR report check");
  for (const r of routes) assert.match(r.line, /limiter/, `${r.method} ${r.path} must be rate limited`);
});

test("every signed-in laboratory route checks a permission, except the subscription status route", () => {
  for (const r of routes.filter(r => /verifyUser/.test(r.line))) {
    if (r.path === "/subscription") continue;
    assert.match(r.line, /guard\("lab\.[a-z]+"/, `${r.method} ${r.path} must call guard(permission)`);
  }
});

test("only read routes may stay available when a plan has ended; money and write routes are always locked", () => {
  for (const r of routes.filter(r => /keepReadable/.test(r.line))) {
    assert.equal(r.method, "get", `${r.path}: keepReadable on a write route`);
    assert.doesNotMatch(r.path, /bills|dues|collection|refund|dashboard/, `${r.path}: money screens must lock`);
  }
});

test("no browser code, config or data file names the private laboratory collections or carries a secret", () => {
  const files = walk("public").filter(f => /\.(js|mjs|html|json)$/.test(f) && !f.startsWith("public/docs/"));
  for (const f of files) {
    const text = read(f);
    assert.ok(!/labData\//.test(text) && !/collection\(\s*db,\s*["']labData/.test(text), `${f} touches labData`);
    assert.ok(!/BEGIN (RSA |EC )?PRIVATE KEY|"private_key"\s*:\s*"-----|rzp_live_[A-Za-z0-9]{6,}|AKIA[0-9A-Z]{16}|whsec_[A-Za-z0-9]{10,}/.test(text), `${f} looks like it contains a secret`);
  }
});

test("Super Admin code never reads a laboratory's patient records, only counts", () => {
  const sa = read("backend/superadmin.js");
  const labPart = sa.slice(sa.indexOf("laboratories ----------"), sa.indexOf("company details ----------"));
  assert.ok(labPart.length > 500);
  for (const forbidden of ["lab_patients\").get", "lab_orders\").get", "lab_results", "lab_reports\").get", "lab_bills", "lab_samples", "lab_settings"]) assert.ok(!labPart.includes(forbidden), `superadmin lab section references ${forbidden}`);
  assert.ok(/count\(\)\.get\(\)/.test(labPart), "usage is read with aggregate counts");
  assert.ok(!/\.docs\b/.test(labPart.slice(labPart.indexOf('router.get("/labs/:id"'), labPart.indexOf("categories, add business, demo"))), "the usage route must not iterate documents");
});

test("rules keep laboratory records and the report-check index closed to every browser", () => {
  const rules = read("firestore.rules");
  assert.match(rules, /match \/labData\/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rules, /match \/labVerify\/\{token\}\s*\{[^}]*allow read, write: if false;/);
});

test("list endpoints are bounded so one large laboratory cannot exhaust memory", () => {
  for (const [name, re] of [["samples", /lab_samples"\)\)\.where\("date", "==", date\)\.limit\(/], ["orders by day", /lab_orders"\)\)\.where\("date", "==", date\)\.limit\(/], ["bills", /lab_bills"\)\)\.orderBy\("createdAt", "desc"\)\.limit\(/], ["dues", /balance", ">", 0\)\.limit\(/], ["patient search", /SEARCH_LIMIT/]]) assert.match(lab, re, `${name} must have a limit`);
});

test("audit entries record ids and counts, not patient details", () => {
  for (const m of lab.matchAll(/audit\(db, businessId, "([a-z_]+)", req, [a-zA-Z.]+, (\{[^\n]*\})\)/g)) assert.doesNotMatch(m[2], /\b(name|phone|email|address|dob|age)\b\s*[:,}]/, `audit "${m[1]}" logs a personal field: ${m[2]}`);
});
