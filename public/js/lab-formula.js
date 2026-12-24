/* =========================================================
   LAB FORMULA ENGINE: a small safe arithmetic parser and evaluator. No I/O, no imports.
   Numbers, parameter names, + - * / and parentheses, and ROUND, MIN, MAX, ABS. There is no eval and no Function.
   It does arithmetic only: a missing input, a division by zero or a non-finite result is "not calculable"
   (never 0). Every formula is the laboratory's own; nothing clinical is built in.
========================================================= */
export const MAX_FORMULA_LENGTH = 200;
const FUNCTIONS = { ROUND: [2, 2], MIN: [1, 8], MAX: [1, 8], ABS: [1, 1] };

/** The name a parameter goes by inside a formula: its code with dashes as underscores (capitals; formulas ignore case), never starting with a digit. */
export const refOf = code => { const r = String(code || "").replace(/-/g, "_").toUpperCase(); return /^[A-Za-z_]/.test(r) ? r : `P_${r}`; };

/* ---------- parser ---------- */
function tokenize(source) {
  const tokens = []; const re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([A-Za-z_][A-Za-z0-9_]*)|([-+*/(),]))/y; let i = 0;
  const text = String(source ?? "");
  while (i < text.length) {
    if (/^\s*$/.test(text.slice(i))) break;
    re.lastIndex = i; const m = re.exec(text);
    if (!m) throw new Error(`Unexpected character "${text.slice(i).trim()[0]}" in the formula.`);
    tokens.push(m[1] !== undefined ? { t: "num", v: Number(m[1]) } : m[2] !== undefined ? { t: "id", v: m[2] } : { t: m[3] });
    i = re.lastIndex;
  }
  return tokens;
}

/** Parse a formula to a tree, or throw an Error with a plain message. */
export function parseFormula(source) {
  const text = String(source ?? "").trim();
  if (!text) throw new Error("The formula is empty.");
  if (text.length > MAX_FORMULA_LENGTH) throw new Error(`A formula can be at most ${MAX_FORMULA_LENGTH} characters.`);
  const tokens = tokenize(text); let pos = 0;
  const peek = () => tokens[pos], take = () => tokens[pos++];
  const expect = type => { if (peek()?.t !== type) throw new Error(`Expected "${type}" in the formula.`); return take(); };
  function expr() { let left = term(); while (peek() && (peek().t === "+" || peek().t === "-")) { const op = take().t; left = { op, l: left, r: term() }; } return left; }
  function term() { let left = unary(); while (peek() && (peek().t === "*" || peek().t === "/")) { const op = take().t; left = { op, l: left, r: unary() }; } return left; }
  function unary() { if (peek()?.t === "-") { take(); return { op: "neg", v: unary() }; } if (peek()?.t === "+") { take(); return unary(); } return primary(); }
  function primary() {
    const tok = take();
    if (!tok) throw new Error("The formula ends too soon.");
    if (tok.t === "num") return { num: tok.v };
    if (tok.t === "(") { const inner = expr(); expect(")"); return inner; }
    if (tok.t === "id") {
      if (peek()?.t === "(") {
        const name = tok.v.toUpperCase(), spec = FUNCTIONS[name];
        if (!spec) throw new Error(`Unknown function ${tok.v}. Allowed: ${Object.keys(FUNCTIONS).join(", ")}.`);
        take(); const args = [];
        if (peek()?.t !== ")") { args.push(expr()); while (peek()?.t === ",") { take(); args.push(expr()); } }
        expect(")");
        if (args.length < spec[0] || args.length > spec[1]) throw new Error(`${name} needs ${spec[0] === spec[1] ? spec[0] : `${spec[0]} to ${spec[1]}`} value(s).`);
        return { fn: name, args };
      }
      return { ref: tok.v.toUpperCase() };
    }
    throw new Error(`Unexpected "${tok.t}" in the formula.`);
  }
  const tree = expr();
  if (pos < tokens.length) throw new Error(`Unexpected "${tokens[pos].t === "num" ? tokens[pos].v : tokens[pos].v ?? tokens[pos].t}" in the formula.`);
  return tree;
}

/** The parameter names a parsed formula reads. */
export function refsIn(tree, found = new Set()) {
  if (tree.ref) found.add(tree.ref);
  for (const key of ["l", "r", "v"]) if (tree[key]) refsIn(tree[key], found);
  for (const arg of tree.args || []) refsIn(arg, found);
  return found;
}

/** Evaluate a parsed tree. Returns { ok: true, value } or { ok: false, reason }. */
export function evaluate(tree, values) {
  const fail = reason => { throw Object.assign(new Error(reason), { calc: true }); };
  const go = node => {
    if (node.num !== undefined) return node.num;
    if (node.ref !== undefined) { const v = values[node.ref]; if (v === null || v === undefined || v === "" || !Number.isFinite(Number(v))) fail(`${node.ref} has no value yet`); return Number(v); }
    if (node.op === "neg") return -go(node.v);
    if (node.op) {
      const a = go(node.l), b = go(node.r);
      if (node.op === "+") return a + b; if (node.op === "-") return a - b; if (node.op === "*") return a * b;
      if (b === 0) fail("division by zero"); return a / b;
    }
    const args = node.args.map(go);
    if (node.fn === "ABS") return Math.abs(args[0]);
    if (node.fn === "MIN") return Math.min(...args);
    if (node.fn === "MAX") return Math.max(...args);
    const digits = args[1]; if (!Number.isInteger(digits) || digits < 0 || digits > 6) fail("ROUND needs 0 to 6 decimals");
    return roundTo(args[0], digits);
  };
  try { const value = go(tree); return Number.isFinite(value) ? { ok: true, value } : { ok: false, reason: "the result is not a finite number" }; }
  catch (error) { if (error.calc) return { ok: false, reason: error.message }; throw error; }
}

/** Round half away from zero, avoiding binary drift (1.005 -> 1.01). */
export function roundTo(value, decimals) {
  const f = 10 ** decimals, n = Math.abs(value) * f, r = Math.round(Number((n + Number.EPSILON * n).toPrecision(15)));
  return (value < 0 ? -r : r) / f;
}

/**
 * Check every formula in a parameter list: it parses, reads only other numeric parameters of this test, does not read itself,
 * and the formulas do not depend on each other in a circle. Returns an error message, or "" when fine.
 */
export function checkFormulas(parameters) {
  const byRef = new Map(parameters.map(p => [refOf(p.code), p]));
  const graph = new Map();
  for (const p of parameters) {
    if (!p.formula) continue;
    if (p.kind !== "number") return `${p.name}: only a number parameter can have a formula.`;
    let tree; try { tree = parseFormula(p.formula); } catch (e) { return `${p.name}: ${e.message}`; }
    const deps = [...refsIn(tree)];
    for (const d of deps) {
      const target = byRef.get(d);
      if (!target) return `${p.name}: the formula uses "${d}", which is not a parameter of this test.`;
      if (target.kind !== "number") return `${p.name}: "${d}" is not a number parameter.`;
      if (target === p) return `${p.name}: a formula cannot use its own value.`;
    }
    graph.set(refOf(p.code), deps);
  }
  const state = new Map();
  const visit = node => {
    if (state.get(node) === 2) return false; if (state.get(node) === 1) return true;
    state.set(node, 1); for (const d of graph.get(node) || []) if (visit(d)) return true; state.set(node, 2); return false;
  };
  for (const node of graph.keys()) if (visit(node)) return "The formulas depend on each other in a circle.";
  return "";
}

