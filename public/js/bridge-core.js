/* =========================================================
   BRIDGE CORE: rules for print jobs sent to the SCAN2PLATE Bridge
   (a small program on the shop's computer that talks to a printer).
   No I/O. The server validates with this; the agent renders with it.

   A job carries structured lines, never raw printer bytes: the server
   cannot be used to push arbitrary commands at a printer, and the agent
   builds the bytes itself.
========================================================= */
export const MAX_LINES = 80;
export const MAX_TEXT = 64;
export const JOB_KINDS = ["test", "receipt"];
export const PRINTER_TYPES = ["tcp", "file"];
export const ONLINE_WITHIN_MS = 90_000;
export const QUEUED_EXPIRES_MS = 10 * 60_000;
export const UNCONFIRMED_AFTER_MS = 2 * 60_000;
export const PAIRING_TTL_MS = 10 * 60_000;
export const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";     // no 0/O/1/I/L

const ALIGN = ["left", "center", "right"];
const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * Clean a job's lines. Each line is { t, a?, b?, r?, big? }:
 *   t text, a alignment, b bold, r right-hand text (a two-column line), big double size.
 * Anything else is dropped. Returns { ok, error?, lines }.
 */
export function validateLines(input) {
  if (!Array.isArray(input) || !input.length) return { ok: false, error: "Add at least one line to print.", lines: [] };
  if (input.length > MAX_LINES) return { ok: false, error: `A print job can have at most ${MAX_LINES} lines.`, lines: [] };
  const lines = input.map(line => {
    const t = text(line?.t, MAX_TEXT), r = text(line?.r, MAX_TEXT);
    const out = { t };
    if (r) out.r = r;
    out.a = ALIGN.includes(line?.a) ? line.a : "left";
    if (line?.b === true) out.b = true;
    if (line?.big === true) out.big = true;
    return out;
  });
  return { ok: true, lines };
}

export function testReceiptLines(businessName = "") {
  return [
    { t: text(businessName, 40) || "SCAN2PLATE", a: "center", b: true, big: true },
    { t: "Printer test", a: "center" },
    { t: "------------------------------------------------", a: "left" },
    { t: "Left aligned", a: "left" }, { t: "Centered", a: "center" }, { t: "Right aligned", a: "right" },
    { t: "Item", r: "Amount", b: true },
    { t: "Sample item x 2", r: "Rs. 100.00" },
    { t: "Rs. symbol and Indian text are printed as plain ASCII", a: "left" },
    { t: "------------------------------------------------", a: "left" },
    { t: "If you can read this, the Bridge reached the printer.", a: "center" }
  ];
}

/** Wrap text to a width, breaking on spaces, hard-breaking long words. */
export function wrap(value, width) {
  const words = String(value).split(" "), rows = [];
  let row = "";
  for (let word of words) {
    while (word.length > width) { if (row) { rows.push(row); row = ""; } rows.push(word.slice(0, width)); word = word.slice(width); }
    if (!row) row = word;
    else if ((row + " " + word).length <= width) row += " " + word;
    else { rows.push(row); row = word; }
  }
  if (row) rows.push(row);
  return rows.length ? rows : [""];
}

/** Printers speak ASCII by default: map the few characters receipts use and drop the rest. */
export function toPrinterText(value) {
  return String(value)
    .replace(/₹/g, "Rs.").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, "...").replace(/×/g, "x")
    .replace(/[^\x20-\x7e]/g, "?");
}

export const isOnline = (device, now = Date.now()) => Boolean(device && !device.revoked && Number(device.lastSeenMs) > 0 && now - Number(device.lastSeenMs) <= ONLINE_WITHIN_MS);
