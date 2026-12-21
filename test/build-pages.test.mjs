import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPages } from "../scripts/build-pages.mjs";

const out = buildPages(join(mkdtempSync(join(tmpdir(), "pages-")), "site"));
test.after(() => rmSync(out, { recursive: true, force: true }));
const has = path => existsSync(join(out, path));

test("every root link on the homepage resolves", () => {
  const html = readFileSync(join(out, "index.html"), "utf8");
  const links = [...html.matchAll(/(?:href|src)="(\/[^"#?]*)/g)].map(m => m[1]).filter(path => path !== "/");
  assert.ok(links.length > 20);
  const broken = [...new Set(links)].filter(path => !has(path) && !has(`${path}.html`));
  assert.deepEqual(broken, []);
});

test("old addresses used by QR codes and installed apps still exist", () => {
  for (const path of ["index.html", "public/index.html", "admin-login.html", "public/admin-login.html", "bill.html", "public/bill.html", "public/track.html", "kitchen-dashboard.html", "app/latest.json", "app/scan2plate-billing.apk", "CNAME", "restaurant-onboarding.html"]) assert.ok(has(path), path);
});

test("internal files are not published", () => {
  for (const path of ["backend", "docs", "test", "scripts", "desktop", "mobile", "node_modules", "firestore.rules", "firebase.json", "README.md", "package.json", ".github", ".git"]) assert.ok(!has(path), path);
});
