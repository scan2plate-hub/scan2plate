/* =========================================================
   A small QR Code encoder (ISO/IEC 18004), no dependencies. No I/O.
   Byte mode, error correction level M, versions 1 to 6 (up to 106 bytes), automatic mask choice.
   Enough for a short verification link. Longer text is refused, never truncated.
   The output is checked in tests by decoding it with an independent QR decoder.
========================================================= */

// Level M: [data codewords in total, error-correction codewords per block, blocks in group 1, data codewords in a group-1 block]
const M_TABLE = { 1: [16, 10, 1, 16], 2: [28, 16, 1, 28], 3: [44, 26, 1, 44], 4: [64, 18, 2, 32], 5: [86, 24, 2, 43], 6: [108, 16, 4, 27] };
const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34] };
export const QR_MAX_BYTES = 106;

/* ----- Galois field 256 (x^8 + x^4 + x^3 + x^2 + 1) ----- */
const EXP = new Array(512), LOG = new Array(256);
{ let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; }
const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);
function generator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) { const next = new Array(poly.length + 1).fill(0); poly.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]); }); poly = next; }
  return poly;
}
function remainder(data, degree) {
  const gen = generator(degree), out = new Array(degree).fill(0);
  for (const byte of data) { const factor = byte ^ out.shift(); out.push(0); if (factor) gen.slice(1).forEach((g, i) => { out[i] ^= mul(g, factor); }); }
  return out;
}

function codewordsFor(text, version) {
  const bytes = [...new TextEncoder().encode(text)], [dataTotal, ecPer, blocks, blockSize] = M_TABLE[version];
  const bits = []; const push = (value, count) => { for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4); push(bytes.length, 8); bytes.forEach(b => push(b, 8));
  push(0, Math.min(4, dataTotal * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; data.length < dataTotal; pad ^= 0xec ^ 0x11) data.push(pad);
  const dataBlocks = [], ecBlocks = [];
  for (let b = 0; b < blocks; b++) { const chunk = data.slice(b * blockSize, (b + 1) * blockSize); dataBlocks.push(chunk); ecBlocks.push(remainder(chunk, ecPer)); }
  const out = [];
  for (let i = 0; i < blockSize; i++) dataBlocks.forEach(block => out.push(block[i]));
  for (let i = 0; i < ecPer; i++) ecBlocks.forEach(block => out.push(block[i]));
  return out;
}

/* ----- matrix ----- */
function blank(size) { return { size, cells: Array.from({ length: size }, () => new Array(size).fill(null)) }; }
function finder(m, r, c) {
  for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
    const rr = r + dr, cc = c + dc; if (rr < 0 || cc < 0 || rr >= m.size || cc >= m.size) continue;
    m.cells[rr][cc] = (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) || (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
  }
}
function align(m, r, c) { for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) m.cells[r + dr][c + dc] = Math.max(Math.abs(dr), Math.abs(dc)) !== 1; }
function function_patterns(version) {
  const size = 17 + 4 * version, m = blank(size);
  finder(m, 0, 0); finder(m, 0, size - 7); finder(m, size - 7, 0);
  for (let i = 8; i < size - 8; i++) { m.cells[6][i] = i % 2 === 0; m.cells[i][6] = i % 2 === 0; }
  const pos = ALIGN[version];
  for (const r of pos) for (const c of pos) { if ((r === 6 && c === 6) || (r === 6 && c === pos[pos.length - 1]) || (c === 6 && r === pos[pos.length - 1])) continue; align(m, r, c); }
  m.cells[size - 8][8] = true;                                           // the always-dark module
  const reserved = m.cells.map(row => row.map(v => v !== null));
  for (let i = 0; i < 9; i++) { reserved[8][i] = true; reserved[i][8] = true; }
  for (let i = 0; i < 8; i++) { reserved[8][size - 1 - i] = true; reserved[size - 1 - i][8] = true; }
  return { m, reserved };
}
function place(m, reserved, codewords) {
  const bits = []; codewords.forEach(cw => { for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1); });
  let k = 0, up = true;
  for (let col = m.size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let n = 0; n < m.size; n++) {
      const row = up ? m.size - 1 - n : n;
      for (const c of [col, col - 1]) if (!reserved[row][c]) { m.cells[row][c] = k < bits.length ? bits[k++] === 1 : false; }
    }
    up = !up;
  }
}
const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (_r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0, (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];
function formatBits(mask) {
  const data = (0b00 << 3) | mask;                                       // error correction level M = 00
  let rem = data; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}
function applyMask(base, reserved, mask) {
  const m = { size: base.size, cells: base.cells.map(row => row.slice()) };
  for (let r = 0; r < m.size; r++) for (let c = 0; c < m.size; c++) if (!reserved[r][c] && MASKS[mask](r, c)) m.cells[r][c] = !m.cells[r][c];
  const bits = formatBits(mask), bit = i => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) m.cells[i][8] = bit(i);
  m.cells[7][8] = bit(6); m.cells[8][8] = bit(7); m.cells[8][7] = bit(8);
  for (let i = 9; i < 15; i++) m.cells[8][14 - i] = bit(i);
  for (let i = 0; i < 8; i++) m.cells[8][m.size - 1 - i] = bit(i);
  for (let i = 8; i < 15; i++) m.cells[m.size - 15 + i][8] = bit(i);
  m.cells[m.size - 8][8] = true;
  return m;
}
function penalty(m) {
  const n = m.size, g = m.cells; let score = 0;
  const line = get => { for (let a = 0; a < n; a++) { let run = 1; for (let b = 1; b < n; b++) { if (get(a, b) === get(a, b - 1)) { run++; if (run === 5) score += 3; else if (run > 5) score++; } else run = 1; } } };
  line((r, c) => g[r][c]); line((r, c) => g[c][r]);
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (g[r][c] === g[r][c + 1] && g[r][c] === g[r + 1][c] && g[r][c] === g[r + 1][c + 1]) score += 3;
  const pat = [true, false, true, true, true, false, true, false, false, false, false], rev = [...pat].reverse();
  for (let r = 0; r < n; r++) for (let c = 0; c <= n - 11; c++) for (const p of [pat, rev]) {
    if (p.every((v, i) => g[r][c + i] === v)) score += 40; if (p.every((v, i) => g[c + i][r] === v)) score += 40;
  }
  const dark = g.flat().filter(Boolean).length; score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

/** The module matrix (array of rows of booleans, true = dark) for a text. Throws when the text is too long. */
export function qrMatrix(text) {
  const length = new TextEncoder().encode(String(text)).length;
  if (!length) throw new Error("Nothing to encode.");
  const version = Object.keys(M_TABLE).map(Number).find(v => length <= M_TABLE[v][0] - 2);
  if (!version) throw new Error(`This text is too long for the QR code (at most ${QR_MAX_BYTES} bytes).`);
  const { m, reserved } = function_patterns(version);
  place(m, reserved, codewordsFor(String(text), version));
  let best = null, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) { const candidate = applyMask(m, reserved, mask), score = penalty(candidate); if (score < bestScore) { bestScore = score; best = candidate; } }
  return best.cells;
}

/** An SVG string for a QR code with the required four-module quiet zone. */
export function qrSvg(text, { module = 3 } = {}) {
  const cells = qrMatrix(text), n = cells.length, total = (n + 8) * module; let path = "";
  cells.forEach((row, r) => row.forEach((dark, c) => { if (dark) path += `M${(c + 4) * module} ${(r + 4) * module}h${module}v${module}h-${module}z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${total}" height="${total}" role="img" aria-label="QR code to verify this report"><rect width="${total}" height="${total}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
