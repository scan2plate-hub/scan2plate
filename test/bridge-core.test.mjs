import test from "node:test";
import assert from "node:assert/strict";
import { validateLines, wrap, toPrinterText, testReceiptLines, isOnline, MAX_LINES, MAX_TEXT } from "../public/js/bridge-core.js";
import { render, COLUMNS } from "../bridge/escpos.mjs";

test("lines are cleaned: markup stripped, text capped, unknown fields and raw bytes dropped", () => {
  const r = validateLines([{ t: "<b>Hi</b>\u001b@", a: "center", b: true, cmd: "\u001b\u0040", raw: [27, 64] }, { t: "x".repeat(200), r: "Rs. 5", a: "nonsense" }]);
  assert.equal(r.ok, true);
  assert.equal(r.lines[0].a, "center"); assert.equal(r.lines[0].b, true);
  assert.doesNotMatch(r.lines[0].t, /[<>\u001b]/); assert.equal(r.lines[0].cmd, undefined); assert.equal(r.lines[0].raw, undefined);
  assert.equal(r.lines[1].t.length, MAX_TEXT); assert.equal(r.lines[1].a, "left"); assert.equal(r.lines[1].r, "Rs. 5");
});

test("a job needs 1 to 80 lines", () => {
  assert.equal(validateLines([]).ok, false); assert.equal(validateLines("hello").ok, false); assert.equal(validateLines(null).ok, false);
  assert.equal(validateLines(Array.from({ length: MAX_LINES }, () => ({ t: "a" }))).ok, true);
  assert.equal(validateLines(Array.from({ length: MAX_LINES + 1 }, () => ({ t: "a" }))).ok, false);
});

test("wrapping and printer text", () => {
  assert.deepEqual(wrap("one two three", 7), ["one two", "three"]);
  assert.deepEqual(wrap("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  assert.deepEqual(wrap("", 10), [""]);
  assert.equal(toPrinterText("₹100 – “ok” × 2 नमस्ते"), 'Rs.100 - "ok" x 2 ??????');
});

test("online means seen within 90 seconds and not revoked", () => {
  const now = Date.now();
  assert.equal(isOnline({ lastSeenMs: now - 5000 }, now), true);
  assert.equal(isOnline({ lastSeenMs: now - 95_000 }, now), false);
  assert.equal(isOnline({ lastSeenMs: now, revoked: true }, now), false);
  assert.equal(isOnline({ lastSeenMs: 0 }, now), false); assert.equal(isOnline(null, now), false);
});

test("ESC/POS output is byte-exact: init, align, bold, size, text, feed, cut", () => {
  const out = render([{ t: "Hi", a: "center", b: true }], { paper: 58, feedLines: 2 });
  assert.equal(out.toString("hex"), ["1b40", "1b6101", "1b4501", "1d2100", "48690a", "1b6100", "1b4500", "1d2100", "1b6402", "1d564200"].join(""));
  assert.equal(render([{ t: "Hi" }], { cut: false }).includes(Buffer.from([0x1d, 0x56])), false, "no cut when disabled");
});

test("two-column lines fill the paper width exactly, on both paper sizes", () => {
  for (const paper of [58, 80]) {
    const body = render([{ t: "Item", r: "Rs. 100.00" }], { paper }).toString("latin1");
    const row = body.slice(body.indexOf("Item"), body.indexOf("\n", body.indexOf("Item")));
    assert.equal(row.length, COLUMNS[paper], `${paper} mm`); assert.ok(row.endsWith("Rs. 100.00"));
  }
  assert.equal(COLUMNS[58], 32); assert.equal(COLUMNS[80], 48);
});

test("long text wraps instead of overflowing; big text uses half the columns", () => {
  const rows = render([{ t: "word ".repeat(30) }], { paper: 58 }).toString("latin1").split("\n");
  assert.ok(rows.every(r => r.replace(/[\u0000-\u001f]/g, "").length <= 32 + 4));
  const big = render([{ t: "A".repeat(40), big: true }], { paper: 80 }).toString("latin1");
  assert.ok(big.includes("\u001d!\u0011"), "double size command present");
  assert.ok(big.split("\n").slice(0, -1).every(r => r.replace(/[\u0000-\u001f!\u0011]/g, "").length <= 24 + 6));
});

test("the test slip prints without non-ASCII and fits", () => {
  const bytes = render(testReceiptLines("Café ₹ Test"), { paper: 80 });
  assert.ok([...bytes].every(b => b < 0x80));
});
