/* =========================================================
   LAB REPORT CORE (Phase 3): result review states, report design settings, the frozen report content, report numbers
   and the printable A4 HTML. No I/O. Shared by the backend (builds and stores the content) and the report page (renders it).

   NO CLINICAL CONTENT: the laboratory name, address, signatory names and qualifications, registration numbers, accreditation
   text and every remark are typed by the laboratory. Nothing is pre-filled or invented, and a report cannot be issued
   until a signatory has been configured. The words printed on a report are only: the laboratory's own text, the results
   (value, unit, the laboratory's own range, flag) and neutral labels.
========================================================= */

/* ---------- result review states ---------- */
export const RESULT_STATES = ["entered", "verified", "approved"];
/** Technologist verification: the result must be fully entered and still be in the "entered" state. */
export const canVerify = r => !!r && r.status === "entered" && r.complete === true;
/** Doctor/approver sign-off: only a verified result. */
export const canApprove = r => !!r && r.status === "verified";
/** A change to a saved value is a normal save (verification is withdrawn) until approved; after approval only an amendment is allowed. */
export const isLocked = r => !!r && r.status === "approved";


/* ---------- report layout (presentation only: it never changes a result) ---------- */
export const REPORT_TEMPLATES = [
  { id: "standard", name: "Scan2Plate standard", description: "The original layout: logo and name over an accent rule, patient box, one table per test." },
  { id: "minimal-clinical", name: "Minimal clinical", description: "Clean typography, thin rules and plenty of white space." },
  { id: "modern-diagnostic", name: "Modern diagnostic", description: "Coloured header band, shaded rows and bold abnormal flags." },
  { id: "traditional-pathology", name: "Traditional pathology", description: "Bordered letterhead and ruled tables, in the style many pathology labs print." },
  { id: "hospital-style", name: "Hospital style", description: "Compact two-column header and tight rows, built for long reports." },
  { id: "classic-letterhead", name: "Classic letterhead", description: "Coloured band, patient block with the QR code beside it, signature panel and a footer strip." }
];
export const TEMPLATE_IDS = REPORT_TEMPLATES.map(t => t.id);
export const PAPER_SIZES = { A4: { w: 210, h: 297, label: "A4 (210 × 297 mm)" }, A5: { w: 148, h: 210, label: "A5 (148 × 210 mm)" }, Letter: { w: 216, h: 279, label: "Letter (8.5 × 11 in)" } };
export const FONT_SIZES = { small: 12, normal: 14, large: 16 };
export const DEFAULT_DESIGN = { template: "standard", paper: "A4", accent: "#f39a2b", fontSize: "normal", showQr: true, showLetterhead: true, letterheadSpace: 40, reportPrefix: "RPT" };
const HEX = /^#[0-9a-fA-F]{6}$/;
/** The layout choices. Anything missing or unknown falls back to the default, so an old report or a bad value still prints. */
export function normaliseDesign(input = {}) {
  const d = DEFAULT_DESIGN, mm = Number(input.letterheadSpace);
  const prefix = String(input.reportPrefix ?? d.reportPrefix).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return {
    template: TEMPLATE_IDS.includes(input.template) ? input.template : d.template,
    paper: PAPER_SIZES[input.paper] ? input.paper : d.paper,
    accent: HEX.test(String(input.accent || "")) ? String(input.accent).toLowerCase() : d.accent,
    fontSize: FONT_SIZES[input.fontSize] ? input.fontSize : d.fontSize,
    showQr: input.showQr !== false,
    showLetterhead: input.showLetterhead !== false,
    letterheadSpace: Number.isFinite(mm) ? Math.min(80, Math.max(0, Math.round(mm))) : d.letterheadSpace,
    reportPrefix: prefix || d.reportPrefix
  };
}
/** Errors for design values that are present but not usable (so a typo is told, not silently replaced). */
export function designErrors(input = {}) {
  const errors = [];
  if (input.template !== undefined && !TEMPLATE_IDS.includes(input.template)) errors.push("Choose one of the listed report layouts.");
  if (input.paper !== undefined && !PAPER_SIZES[input.paper]) errors.push("Choose A4, A5 or Letter paper.");
  if (input.accent !== undefined && input.accent !== "" && !HEX.test(String(input.accent))) errors.push("The accent colour must look like #f39a2b.");
  if (input.fontSize !== undefined && !FONT_SIZES[input.fontSize]) errors.push("Choose a small, normal or large text size.");
  if (input.reportPrefix !== undefined && input.reportPrefix !== "" && !/^[A-Za-z0-9]{1,8}$/.test(String(input.reportPrefix))) errors.push("The report number prefix can use 1 to 8 letters or digits.");
  if (input.letterheadSpace !== undefined && input.letterheadSpace !== "" && !(Number(input.letterheadSpace) >= 0 && Number(input.letterheadSpace) <= 80)) errors.push("Letterhead space must be between 0 and 80 mm.");
  return errors;
}

/* ---------- design settings ---------- */
const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
export const MAX_SIGNATORIES = 5;
export const MAX_LOGO_CHARS = 150_000;                                   // about 110 KB of image
const LOGO = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

/** The laboratory's own report design. A logo must be an embedded PNG or JPEG (never a link or an SVG), so a printed report loads nothing from anywhere else. */
export function validateReportSettings(input = {}) {
  const errors = [];
  const labName = text(input.labName, 100);
  if (labName.length < 2) errors.push("Enter the laboratory name as it should print.");
  const email = text(input.email, 100);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push("Enter a valid email address, or leave it blank.");
  const logo = String(input.logo ?? "").trim();
  if (logo && (logo.length > MAX_LOGO_CHARS || !LOGO.test(logo))) errors.push("The logo must be a PNG or JPEG image under about 100 KB.");
  errors.push(...designErrors(input));
  const raw = Array.isArray(input.signatories) ? input.signatories : [];
  if (raw.length > MAX_SIGNATORIES) errors.push(`At most ${MAX_SIGNATORIES} signatories.`);
  const signatories = [], seen = new Set();
  raw.slice(0, MAX_SIGNATORIES).forEach((s, i) => {
    const name = text(s?.name, 80);
    if (!name) { errors.push(`Signatory ${i + 1} needs a name.`); return; }
    let id = text(s?.id, 12).toLowerCase().replace(/[^a-z0-9]/g, "") || `s${i + 1}`;
    while (seen.has(id)) id += "x";
    seen.add(id);
    signatories.push({ id, name, qualification: text(s?.qualification, 100), designation: text(s?.designation, 60), regNo: text(s?.regNo, 40) });
  });
  return {
    ok: !errors.length, errors,
    value: { labName, address: text(input.address, 200), phone: text(input.phone, 30), email, website: text(input.website, 100), accreditation: text(input.accreditation, 120), footerNote: text(input.footerNote, 300), logo, signatories, ...normaliseDesign(input) }
  };
}

/* ---------- numbers ---------- */
/** A report number: the same for every revision of an order's report. */
export const reportNo = (financialYear, sequence, prefix = "RPT") => `${normaliseDesign({ reportPrefix: prefix }).reportPrefix}/${financialYear}/${String(sequence).padStart(6, "0")}`;
export const revisionLabel = (no, revision) => (revision > 1 ? `${no}-R${revision - 1}` : no);
export const isToken = value => /^[a-f0-9]{32}$/.test(String(value));
export const verifyUrl = (origin, token) => `${String(origin).replace(/\/+$/, "")}/verify.html?t=${token}`;

/** JSON with sorted keys, so the same content always gives the same text (and so the same hash). */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

import { renderCultureHtml } from "./lab-culture-core.js?v=s2p-47b788e24152";

/* ---------- content ---------- */
export function rangeText(range) {
  if (!range) return "";
  if (range.expected !== undefined) return `${range.expected}`;
  const has = v => v !== null && v !== undefined;
  if (has(range.low) && has(range.high)) return `${range.low} – ${range.high}`;
  if (has(range.low)) return `> ${range.low}`;
  if (has(range.high)) return `< ${range.high}`;
  return "";
}
const shown = row => (row.value === null || row.value === undefined ? "" : row.kind === "number" ? Number(row.value).toFixed(row.decimals ?? 0) : String(row.value));
const FLAG_SHORT = { low: "L", high: "H", "critical-low": "LL", "critical-high": "HH", abnormal: "A" };

/**
 * The frozen content of one report revision. `tests` are the APPROVED results: { name, rows (from buildSheet), remarks }.
 * `pending` are test names with no approved result yet. Everything printed comes from here, so reprinting an old revision
 * always shows exactly what was issued, whatever has changed since.
 */
export function buildReportContent({ settings, signatory, order, patient, samples, tests, pending }) {
  return {
    lab: { name: settings.labName, address: settings.address || "", phone: settings.phone || "", email: settings.email || "", website: settings.website || "", accreditation: settings.accreditation || "", footerNote: settings.footerNote || "", logo: settings.logo || "" },
    patient: { name: patient.name || "", labNo: patient.labNo || "", gender: patient.gender || "", age: patient.age || "", referredBy: order.referredBy || "" },
    order: { sampleNo: order.sampleNo || "", date: order.date || "", samples: (samples || []).map(s => ({ accession: s.accession, type: s.sampleType })) },
    tests: tests.map(t => ({
      name: t.name, remarks: t.remarks || "", approvedOn: t.approvedOn || "", ...(t.culture ? { culture: t.culture } : {}),
      rows: t.rows.filter(r => r.value !== null && r.value !== undefined).map(r => ({ name: r.name, value: shown(r), unit: r.unit || "", range: rangeText(r.range), flag: FLAG_SHORT[r.flag] || "", flagged: !!r.flag && r.flag !== "normal", critical: !!r.flag && r.flag.startsWith("critical"), heading: r.heading || "" }))
    })),
    pending: pending || [],
    signatory: { name: signatory.name, qualification: signatory.qualification || "", designation: signatory.designation || "", regNo: signatory.regNo || "" }
  };
}

/* ---------- printable HTML ---------- */
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const LOGO_SAFE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

/** The A4 report body as HTML. Every value is escaped. `meta` = { reportNo, revision, issuedOn, qrSvg, current }. */
export function renderReportHtml(content, meta) {
  const c = content, no = revisionLabel(meta.reportNo, meta.revision), d = normaliseDesign(meta.design), paper = PAPER_SIZES[d.paper];
  const logo = c.lab.logo && LOGO_SAFE.test(c.lab.logo) ? `<img class="rp-logo" src="${c.lab.logo}" alt="">` : "";
  const contact = [c.lab.phone, c.lab.email, c.lab.website].filter(Boolean).map(esc).join(" · ");
  const tests = c.tests.map(t => t.culture ? `<section class="rp-test"><h3>${esc(t.name)}</h3>${renderCultureHtml(t.culture)}</section>` : `<section class="rp-test"><h3>${esc(t.name)}</h3>
    <table><thead><tr><th>Test</th><th>Result</th><th></th><th>Unit</th><th>Reference range</th></tr></thead><tbody>${t.rows.map(r => `${r.heading ? `<tr class="rp-head"><td colspan="5">${esc(r.heading)}</td></tr>` : ""}<tr class="${r.critical ? "rp-crit" : r.flagged ? "rp-flag" : ""}"><td>${esc(r.name)}</td><td class="rp-val">${esc(r.value)}</td><td class="rp-f">${esc(r.flag)}</td><td>${esc(r.unit)}</td><td>${esc(r.range)}</td></tr>`).join("")}</tbody></table>
    ${t.remarks ? `<p class="rp-remarks"><strong>Remarks:</strong> ${esc(t.remarks)}</p>` : ""}</section>`).join("");
  const sig = c.signatory;
  return `<article class="rp-page rp-t-${d.template}" data-paper="${d.paper}" style="--rp-accent:${d.accent};--rp-w:${paper.w}mm;--rp-h:${paper.h}mm;--rp-fs:${FONT_SIZES[d.fontSize]}px;--rp-space:${d.showLetterhead ? 0 : d.letterheadSpace}mm">
    ${d.showLetterhead ? "" : '<div class="rp-space" aria-hidden="true"></div>'}<header class="rp-top"${d.showLetterhead ? "" : " hidden"}>${logo}<div class="rp-lab"><h1>${esc(c.lab.name)}</h1>${c.lab.address ? `<p>${esc(c.lab.address)}</p>` : ""}${contact ? `<p>${contact}</p>` : ""}${c.lab.accreditation ? `<p class="rp-acc">${esc(c.lab.accreditation)}</p>` : ""}</div></header>
    ${meta.current === false ? '<p class="rp-superseded">This revision has been replaced by a newer report.</p>' : ""}
    <section class="rp-patient"><dl>
      <div><dt>Patient</dt><dd>${esc(c.patient.name)}</dd></div><div><dt>Lab no.</dt><dd>${esc(c.patient.labNo)}</dd></div>
      <div><dt>Age / sex</dt><dd>${esc([c.patient.age, c.patient.gender].filter(Boolean).join(" / "))}</dd></div><div><dt>Referred by</dt><dd>${esc(c.patient.referredBy)}</dd></div>
      <div><dt>Sample no.</dt><dd>${esc(c.order.samples.map(s => s.accession).join(", ") || c.order.sampleNo)}</dd></div><div><dt>Registered</dt><dd>${esc(c.order.date)}</dd></div>
      <div><dt>Report no.</dt><dd>${esc(no)}</dd></div><div><dt>Report date</dt><dd>${esc(meta.issuedOn)}</dd></div></dl></section>
    ${tests}
    ${c.pending.length ? `<p class="rp-pending">Results awaiting approval: ${c.pending.map(esc).join(", ")}.</p>` : ""}
    <footer class="rp-foot"><div class="rp-sign"><div class="rp-line"></div><strong>${esc(sig.name)}</strong>${sig.qualification ? `<br>${esc(sig.qualification)}` : ""}${sig.designation ? `<br>${esc(sig.designation)}` : ""}${sig.regNo ? `<br>Reg. no. ${esc(sig.regNo)}` : ""}</div>
      ${d.showQr ? `<div class="rp-qr">${meta.qrSvg || ""}<small>Scan to check this report is genuine</small></div>` : ""}</footer>
    <p class="rp-end">— End of report —${c.lab.footerNote ? `<br>${esc(c.lab.footerNote)}` : ""}</p>
  </article>`;
}
