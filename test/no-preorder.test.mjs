import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { normalizeOrderType } from "../public/js/order-types.js";
import { listBusinessTypes, modulesForBusinessType, MODULES } from "../public/js/business-types.js";

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
function* htmlFiles(dir) {
  for (const name of readdirSync(new URL(`../${dir}`, import.meta.url))) {
    const rel = `${dir}/${name}`;
    if (name === "node_modules") continue;
    if (statSync(new URL(`../${rel}`, import.meta.url)).isDirectory()) yield* htmlFiles(rel);
    else if (/\.(html|webmanifest|txt)$/.test(name)) yield rel;
  }
}

test("no public page, manifest or description promotes pre-orders", () => {
  const offenders = [];
  for (const f of htmlFiles("public")) if (/pre-?orders?/i.test(read(f))) offenders.push(f);
  assert.deepEqual(offenders, []);
});

test("the public ordering page offers delivery and takeaway only: no pre-order, tables or advance payment", () => {
  const html = read("public/customer-order.html"), js = read("public/js/customer-order.js");
  assert.ok(!/preorder|pre-order|advance/i.test(html.replace(/<!--.*?-->/gs, "")));
  assert.ok(!/preorder_dine_in|preorder_web|tableHoldExpiresAt|advancePercentage: *\d|preorderEnabled/.test(js));
  assert.match(html, /value="takeaway"/); assert.match(html, /value="delivery" checked/);
  assert.ok(!html.includes('id="tableGrid"'));
});

test("the admin dashboard has no pre-order tab or settings, and no longer saves pre-order fields", () => {
  const admin = read("public/js/admin.js");
  assert.ok(!/data-online-tab="preorder"/.test(admin));
  assert.ok(!/preorderEnabledField|preorderAdvancePercentage|maxAdvanceBookingDays|enableTableReservation/.test(admin));
});

test("the Pre-Orders plan module is gone from every business type", () => {
  assert.ok(!("preOrder" in MODULES));
  const types = listBusinessTypes();
  assert.ok(types.length > 0);
  for (const t of types) assert.ok(!modulesForBusinessType(t.value || t.id || t).includes("preOrder"), `${t.value || t.id || t} still lists preOrder`);
});

test("orders already placed as dine-in pre-orders are still understood (no data is orphaned)", () => {
  assert.equal(normalizeOrderType("preorder_dine_in"), "dine_in");
  assert.match(read("public/js/track.js"), /preorder_dine_in/);
  assert.match(read("public/js/admin.js"), /preorder_dine_in/);
});
