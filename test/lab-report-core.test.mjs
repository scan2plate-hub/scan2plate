// All laboratory names, people and numbers here are made-up fixtures.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { qrMatrix, qrSvg, QR_MAX_BYTES } from "../public/js/lab-qr.js";
import { RESULT_STATES, canVerify, canApprove, isLocked, validateReportSettings, reportNo, revisionLabel, isToken, verifyUrl, stableStringify, rangeText, buildReportContent, renderReportHtml, MAX_LOGO_CHARS } from "../public/js/lab-report-core.js";

const fingerprint = text => createHash("sha256").update(qrMatrix(text).map(r => r.map(x => (x ? 1 : 0)).join("")).join("\n")).digest("hex");

test("QR: the matrix is well formed (finder patterns, timing, size by length) and refuses long text", () => {
  const m = qrMatrix("A"), n = m.length;
  assert.equal(n, 21, "version 1");
  for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
      const edge = i === 0 || i === 6 || j === 0 || j === 6, core = i >= 2 && i <= 4 && j >= 2 && j <= 4;
      assert.equal(m[r + i][c + j], edge || core, `finder at ${r},${c} cell ${i},${j}`);
    }
  }
  for (let i = 8; i < n - 8; i++) { assert.equal(m[6][i], i % 2 === 0, "row timing"); assert.equal(m[i][6], i % 2 === 0, "column timing"); }
  assert.equal(m[n - 8][8], true, "dark module");
  assert.equal(qrMatrix("x".repeat(14)).length, 21); assert.equal(qrMatrix("x".repeat(15)).length, 25);
  assert.equal(qrMatrix("x".repeat(QR_MAX_BYTES)).length, 17 + 4 * 6);
  assert.throws(() => qrMatrix("x".repeat(QR_MAX_BYTES + 1)), /too long/);
  assert.throws(() => qrMatrix(""), /Nothing/);
});

test("QR: format information is a valid BCH codeword for level M and one of the 8 masks", () => {
  const m = qrMatrix("https://scan2plate.com/verify.html?t=0123456789abcdef0123456789abcdef"), n = m.length;
  let bits = 0; for (let i = 0; i < 15; i++) { const [r, c] = i < 6 ? [i, 8] : i === 6 ? [7, 8] : i === 7 ? [8, 8] : i === 8 ? [8, 7] : [8, 14 - i]; bits |= (m[r][c] ? 1 : 0) << i; }
  const data = ((bits ^ 0x5412) >>> 10) & 31; let rem = data; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  assert.equal(((data << 10) | rem) ^ 0x5412, bits, "BCH check");
  assert.equal(data >>> 3, 0, "error correction level M");
  let copy = 0; for (let i = 0; i < 8; i++) copy |= (m[8][n - 1 - i] ? 1 : 0) << i; for (let i = 8; i < 15; i++) copy |= (m[n - 15 + i][8] ? 1 : 0) << i;
  assert.equal(copy, bits, "the second copy of the format bits matches");
});

test("QR: output is deterministic and matches fingerprints of codes verified with an independent decoder", () => {
  // These two fingerprints are of matrices that were decoded back to their exact text with a separate QR decoder.
  assert.equal(fingerprint("https://scan2plate.com/verify.html?t=0123456789abcdef0123456789abcdef"), "f175fc6306df8ea0ced5424af8ed6b89e7ae2ba3fab6cf4f48e21abe9ff22ff2");
  assert.equal(fingerprint("A"), "bc9009ae87ca68f1d256b69eb26362086d73d9f0b95f1e9f3dccae752626c3b6");
  assert.equal(fingerprint("hello"), fingerprint("hello"));
  assert.notEqual(fingerprint("hello"), fingerprint("hellp"));
  const svg = qrSvg("hello"); assert.match(svg, /^<svg /); assert.ok(!/<script|onload/i.test(svg));
});

test("review states: verify needs a complete entered result; approve needs a verified one; approved is locked", () => {
  assert.deepEqual(RESULT_STATES, ["entered", "verified", "approved"]);
  assert.equal(canVerify({ status: "entered", complete: true }), true);
  assert.equal(canVerify({ status: "entered", complete: false }), false);
  assert.equal(canVerify({ status: "verified", complete: true }), false);
  assert.equal(canVerify(null), false);
  assert.equal(canApprove({ status: "verified" }), true);
  assert.equal(canApprove({ status: "entered", complete: true }), false, "cannot skip verification");
  assert.equal(canApprove({ status: "approved" }), false);
  assert.equal(isLocked({ status: "approved" }), true); assert.equal(isLocked({ status: "verified" }), false);
});

test("report settings: the lab's own text only; logo must be an embedded PNG/JPEG; signatories are cleaned and numbered", () => {
  const ok = validateReportSettings({ labName: "Demo Lab", address: "1 Example Road", email: "a@b.co", signatories: [{ name: "Dr Example", qualification: "MD (Pathology)", regNo: "R-1" }, { name: "Tech Two" }] });
  assert.equal(ok.ok, true); assert.deepEqual(ok.value.signatories.map(s => s.id), ["s1", "s2"]);
  assert.equal(validateReportSettings({}).ok, false, "a name is required");
  assert.equal(validateReportSettings({ labName: "Demo", email: "nope" }).ok, false);
  assert.equal(validateReportSettings({ labName: "Demo", signatories: [{ name: "" }] }).ok, false);
  assert.equal(validateReportSettings({ labName: "Demo", signatories: Array.from({ length: 6 }, (_, i) => ({ name: `P${i}` })) }).ok, false);
  const png = "data:image/png;base64,iVBORw0KGgo=";
  assert.equal(validateReportSettings({ labName: "Demo", logo: png }).ok, true);
  for (const bad of ["https://example.com/logo.png", "data:image/svg+xml;base64,PHN2Zz4=", "javascript:alert(1)", "data:text/html;base64,PGI+", `data:image/png;base64,${"A".repeat(MAX_LOGO_CHARS)}`, "data:image/png;base64,<script>"]) assert.equal(validateReportSettings({ labName: "Demo", logo: bad }).ok, false, bad.slice(0, 30));
  const dup = validateReportSettings({ labName: "Demo", signatories: [{ id: "a", name: "One" }, { id: "a", name: "Two" }] }).value.signatories;
  assert.equal(new Set(dup.map(s => s.id)).size, 2, "ids are made unique");
  assert.ok(!/[<>]/.test(validateReportSettings({ labName: "<b>Demo</b>" }).value.labName));
});

test("report numbers, revisions, tokens and links", () => {
  assert.equal(reportNo("2026-27", 123), "RPT/2026-27/000123");
  assert.equal(revisionLabel("RPT/2026-27/000123", 1), "RPT/2026-27/000123");
  assert.equal(revisionLabel("RPT/2026-27/000123", 3), "RPT/2026-27/000123-R2");
  assert.equal(isToken("0123456789abcdef0123456789abcdef"), true);
  for (const bad of ["", "xyz", "0123456789ABCDEF0123456789ABCDEF", "0123456789abcdef0123456789abcde", "0123456789abcdef0123456789abcdef0"]) assert.equal(isToken(bad), false);
  assert.equal(verifyUrl("https://scan2plate.com/", "t".repeat(32)), `https://scan2plate.com/verify.html?t=${"t".repeat(32)}`);
  assert.ok(verifyUrl("https://scan2plate.com", "0123456789abcdef0123456789abcdef").length <= QR_MAX_BYTES, "the link always fits the QR code");
  assert.equal(stableStringify({ b: 1, a: [2, { d: 1, c: 2 }] }), stableStringify({ a: [2, { c: 2, d: 1 }], b: 1 }));
  assert.notEqual(stableStringify({ a: 1 }), stableStringify({ a: 2 }));
});

const ROWS = [{ name: "Part A", kind: "number", decimals: 1, value: 25, unit: "u", flag: "high", range: { low: 10, high: 20 } }, { name: "Part B", kind: "number", decimals: 1, value: 50, unit: "u", flag: null, range: null }, { name: "Skipped", kind: "number", value: null }, { name: "Colour", kind: "choice", value: "Dark", flag: "abnormal", range: { expected: "Pale" } }];
const build = over => buildReportContent({
  settings: { labName: "Demo Lab", address: "1 Example Road", logo: "" }, signatory: { name: "Dr Example", qualification: "MD", regNo: "R-1" },
  order: { sampleNo: "260105-014", date: "2026-01-05", referredBy: "Dr Ref" }, patient: { name: "Test Patient", labNo: "L000001", gender: "male", age: "30 years" },
  samples: [{ accession: "260105-014-1", sampleType: "blood" }], tests: [{ name: "Panel A", rows: ROWS, remarks: "Repeat in a week" }], pending: ["Urine panel"], ...over
});

test("report content is frozen text: values formatted to their decimals, unentered rows left out, ranges as text", () => {
  const c = build();
  assert.deepEqual(c.tests[0].rows.map(r => [r.name, r.value, r.range, r.flag, r.flagged]), [["Part A", "25.0", "10 – 20", "H", true], ["Part B", "50.0", "", "", false], ["Colour", "Dark", "Pale", "A", true]]);
  assert.equal(c.signatory.name, "Dr Example"); assert.deepEqual(c.pending, ["Urine panel"]);
  assert.equal(stableStringify(build()), stableStringify(build()), "same input, same content");
  assert.notEqual(stableStringify(build()), stableStringify(build({ tests: [{ name: "Panel A", rows: ROWS, remarks: "Different" }] })));
  assert.equal(rangeText({ low: 1 }), "> 1"); assert.equal(rangeText({ high: 2 }), "< 2"); assert.equal(rangeText(null), "");
});

test("printed HTML: every value is escaped, the logo must be an embedded image, superseded revisions say so", () => {
  const evil = build({ settings: { labName: "<img src=x onerror=alert(1)>", address: "\"><script>1</script>", logo: "javascript:alert(1)" }, patient: { name: "<b>x</b>", labNo: "L1" }, tests: [{ name: "<i>t</i>", rows: [{ name: "<u>p</u>", kind: "text", value: "<script>2</script>", flag: null, range: null }], remarks: "<svg onload=1>" }] });
  const html = renderReportHtml(evil, { reportNo: "RPT/2026-27/000001", revision: 1, issuedOn: "2026-01-05", qrSvg: "", current: true });
  assert.ok(!/<img src=x|<script|<svg onload|<b>x|<i>t|<u>p|javascript:/i.test(html), "no markup from data survives");
  assert.ok(!/<img class="rp-logo"/.test(html), "an unsafe logo is dropped");
  const good = renderReportHtml(build({ settings: { labName: "Demo Lab", logo: "data:image/png;base64,iVBORw0KGgo=" } }), { reportNo: "RPT/2026-27/000001", revision: 2, issuedOn: "2026-01-06", qrSvg: "<svg></svg>", current: false });
  assert.match(good, /<img class="rp-logo" src="data:image\/png/); assert.match(good, /RPT\/2026-27\/000001-R1/); assert.match(good, /replaced by a newer report/);
  assert.match(good, /Results awaiting approval: Urine panel/); assert.match(good, /Dr Example/); assert.match(good, /Reg\. no\. R-1/);
});

/* ---------- layout, paper and numbering (Phase C): presentation only ---------- */
import { REPORT_TEMPLATES, PAPER_SIZES, DEFAULT_DESIGN, normaliseDesign, designErrors } from "../public/js/lab-report-core.js";
test("design: unknown or missing values fall back to the defaults, valid ones are kept", () => {
  assert.deepEqual(normaliseDesign({}), DEFAULT_DESIGN);
  assert.deepEqual(normaliseDesign(null ?? undefined), DEFAULT_DESIGN);
  const d = normaliseDesign({ template: "hospital-style", paper: "A5", accent: "#112233", fontSize: "large", showQr: false, showLetterhead: false, letterheadSpace: 55.4, reportPrefix: "lab-9" });
  assert.deepEqual(d, { template: "hospital-style", paper: "A5", accent: "#112233", fontSize: "large", showQr: false, showLetterhead: false, letterheadSpace: 55, reportPrefix: "LAB9" });
  const bad = normaliseDesign({ template: "x", paper: "B9", accent: "red", fontSize: "huge", letterheadSpace: 500, reportPrefix: "!!" });
  assert.deepEqual([bad.template, bad.paper, bad.accent, bad.fontSize, bad.letterheadSpace, bad.reportPrefix], ["standard", "A4", "#f39a2b", "normal", 80, "RPT"]);
  assert.equal(REPORT_TEMPLATES.length, 6);
});
test("design: settings validation tells the user about unusable choices and stores the normalised design", () => {
  const base = { labName: "Demo lab", signatories: [] };
  for (const bad of [{ template: "x" }, { paper: "B9" }, { accent: "red" }, { fontSize: "huge" }, { reportPrefix: "A B" }, { letterheadSpace: 200 }]) assert.equal(validateReportSettings({ ...base, ...bad }).ok, false, JSON.stringify(bad));
  const ok = validateReportSettings({ ...base, template: "classic-letterhead", paper: "Letter", accent: "#37B24D", reportPrefix: "ab12" });
  assert.equal(ok.ok, true); assert.deepEqual([ok.value.template, ok.value.paper, ok.value.accent, ok.value.reportPrefix], ["classic-letterhead", "Letter", "#37b24d", "AB12"]);
  assert.equal(validateReportSettings(base).value.template, "standard", "an old settings record without a design still works");
  assert.equal(designErrors({}).length, 0);
});
test("report number prefix", () => {
  assert.equal(reportNo("2026-27", 5), "RPT/2026-27/000005");
  assert.equal(reportNo("2026-27", 5, "lab1"), "LAB1/2026-27/000005");
  assert.equal(reportNo("2026-27", 5, "??"), "RPT/2026-27/000005");
});
test("every layout and paper renders the same results, escapes everything, and respects the letterhead and QR options", () => {
  const content = { lab: { name: "Demo <b>lab</b>", address: "", phone: "", email: "", website: "", accreditation: "", footerNote: "", logo: "" }, patient: { name: "Sample", labNo: "1", gender: "Female", age: "30 Y", referredBy: "" }, order: { sampleNo: "S1", date: "2026-01-05", samples: [] }, tests: [{ name: "Test A", remarks: "", approvedOn: "", rows: [{ name: "Item", value: "12.3", unit: "u", range: "10 – 20", flag: "", flagged: false, critical: false, heading: "" }] }], pending: [], signatory: { name: "Signer", qualification: "", designation: "", regNo: "" } };
  const meta = { reportNo: "RPT/2026-27/000001", revision: 1, issuedOn: "05 Jan 2026", qrSvg: "<svg id=qr></svg>", current: true };
  for (const t of REPORT_TEMPLATES) for (const paper of Object.keys(PAPER_SIZES)) {
    const html = renderReportHtml(content, { ...meta, design: { template: t.id, paper } });
    assert.match(html, new RegExp(`rp-t-${t.id}`)); assert.match(html, new RegExp(`data-paper="${paper}"`));
    assert.ok(html.includes("12.3") && html.includes("Signer") && html.includes("&lt;b&gt;lab&lt;/b&gt;") && !html.includes("<b>lab"));
  }
  assert.ok(!renderReportHtml(content, { ...meta, design: { showQr: false } }).includes("id=qr"));
  const plain = renderReportHtml(content, { ...meta, design: { showLetterhead: false, letterheadSpace: 45 } });
  assert.match(plain, /--rp-space:45mm/); assert.match(plain, /<header class="rp-top" hidden>/);
  assert.match(renderReportHtml(content, meta), /--rp-space:0mm/);
  assert.match(renderReportHtml(content, { ...meta, design: { accent: "javascript:alert(1)" } }), /--rp-accent:#f39a2b/, "an unusable colour never reaches the style attribute");
});
