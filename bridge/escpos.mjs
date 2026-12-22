/* ESC/POS command builder for 58 mm (32 column) and 80 mm (48 column) receipt
   printers. Pure: lines in, bytes out. Verified byte for byte in
   test/bridge-escpos.test.mjs. NOT yet verified against any physical printer. */
import { wrap, toPrinterText } from "../public/js/bridge-core.js";

export const COLUMNS = { 58: 32, 80: 48 };
const ESC = 0x1b, GS = 0x1d;
const INIT = [ESC, 0x40];
const align = a => [ESC, 0x61, a === "center" ? 1 : a === "right" ? 2 : 0];
const bold = on => [ESC, 0x45, on ? 1 : 0];
const size = big => [GS, 0x21, big ? 0x11 : 0x00];            // double width and height
const feed = n => [ESC, 0x64, n];
const CUT = [GS, 0x56, 0x42, 0x00];                            // feed and partial cut

export function render(lines, { paper = 80, cut = true, feedLines = 3 } = {}) {
  const cols = COLUMNS[paper] || COLUMNS[80];
  const out = [...INIT];
  for (const line of lines) {
    const big = line.big === true, width = big ? Math.floor(cols / 2) : cols;
    out.push(...align(line.a), ...bold(line.b === true), ...size(big));
    const left = toPrinterText(line.t), right = line.r ? toPrinterText(line.r) : "";
    if (right) {
      const room = width - right.length - 1;
      const rows = wrap(left, Math.max(room, 1));
      rows.forEach((row, i) => {
        const last = i === rows.length - 1;
        out.push(...Buffer.from((last ? row.padEnd(width - right.length, " ") + right : row) + "\n", "ascii"));
      });
    } else for (const row of wrap(left, width)) out.push(...Buffer.from(row + "\n", "ascii"));
  }
  out.push(...align("left"), ...bold(false), ...size(false), ...feed(feedLines));
  if (cut) out.push(...CUT);
  return Buffer.from(out);
}
