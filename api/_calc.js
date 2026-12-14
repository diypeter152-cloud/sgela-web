// ============================================================
//  Skolo — safe calculator for the AI's "calculate" tool
//  The model is weak at mental arithmetic (1.01^240, powers of ten,
//  2 x 8 x 10). It sends an expression here and gets an exact number
//  back instead of guessing. No eval(): a small recursive-descent parser.
//
//  Supports: + - * / ^ ( ), unary minus, numbers incl. 3e-6,
//  constants pi, e, functions sqrt cbrt abs sin cos tan asin acos atan
//  (degrees, as in CAPS), log (base 10), ln, exp, round(x, dp).
// ============================================================

const FUNCS = {
  sqrt: (x) => Math.sqrt(x),
  cbrt: (x) => Math.cbrt(x),
  abs: (x) => Math.abs(x),
  sin: (x) => Math.sin((x * Math.PI) / 180),
  cos: (x) => Math.cos((x * Math.PI) / 180),
  tan: (x) => Math.tan((x * Math.PI) / 180),
  asin: (x) => (Math.asin(x) * 180) / Math.PI,
  acos: (x) => (Math.acos(x) * 180) / Math.PI,
  atan: (x) => (Math.atan(x) * 180) / Math.PI,
  log: (x) => Math.log10(x),
  ln: (x) => Math.log(x),
  exp: (x) => Math.exp(x),
  round: (x, dp = 0) => {
    const f = Math.pow(10, dp);
    return Math.round(x * f) / f;
  },
};
const CONSTS = { pi: Math.PI, e: Math.E };

function tokenize(src) {
  const s = String(src)
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-")
    .replace(/π/g, "pi")
    .replace(/\*\*/g, "^");
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = s.slice(i).match(/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/);
      if (!m) throw new Error(`bad number at "${s.slice(i, i + 8)}"`);
      out.push({ t: "num", v: parseFloat(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[a-zA-Z]/.test(c)) {
      const m = s.slice(i).match(/^[a-zA-Z]+/);
      out.push({ t: "id", v: m[0].toLowerCase() });
      i += m[0].length;
      continue;
    }
    if ("+-*/^(),".includes(c)) { out.push({ t: c }); i++; continue; }
    throw new Error(`unexpected character "${c}"`);
  }
  return out;
}

function parse(tokens) {
  let p = 0;
  const peek = () => tokens[p];
  const take = (t) => {
    const tok = tokens[p];
    if (!tok || (t && tok.t !== t)) throw new Error(`expected ${t || "a value"}`);
    p++;
    return tok;
  };

  // expr := term (("+"|"-") term)*
  function expr() {
    let v = term();
    while (peek() && (peek().t === "+" || peek().t === "-")) {
      const op = take().t;
      const r = term();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  // term := unary (("*"|"/") unary)*
  function term() {
    let v = unary();
    while (peek() && (peek().t === "*" || peek().t === "/")) {
      const op = take().t;
      const r = unary();
      v = op === "*" ? v * r : v / r;
    }
    return v;
  }
  // unary := ("-"|"+") unary | power   (so -2^2 = -4, as on a calculator)
  function unary() {
    if (peek() && peek().t === "-") { take(); return -unary(); }
    if (peek() && peek().t === "+") { take(); return unary(); }
    return power();
  }
  // power := atom ("^" unary)?   (right-associative)
  function power() {
    const base = atom();
    if (peek() && peek().t === "^") { take(); return Math.pow(base, unary()); }
    return base;
  }
  function atom() {
    const tok = peek();
    if (!tok) throw new Error("expression ended early");
    if (tok.t === "num") { take(); return tok.v; }
    if (tok.t === "(") { take(); const v = expr(); take(")"); return v; }
    if (tok.t === "id") {
      take();
      if (tok.v in CONSTS) return CONSTS[tok.v];
      const fn = FUNCS[tok.v];
      if (!fn) throw new Error(`unknown name "${tok.v}"`);
      take("(");
      const args = [expr()];
      while (peek() && peek().t === ",") { take(); args.push(expr()); }
      take(")");
      return fn(...args);
    }
    throw new Error(`unexpected "${tok.t}"`);
  }

  const v = expr();
  if (p !== tokens.length) throw new Error(`unexpected "${tokens[p].t}" — use * for multiplication`);
  return v;
}

// Returns { ok:true, value, text } or { ok:false, error }.
export function calculate(expression) {
  try {
    const src = String(expression || "");
    if (!src.trim()) return { ok: false, error: "empty expression" };
    if (src.length > 400) return { ok: false, error: "expression too long; split it into steps" };
    const value = parse(tokenize(src));
    if (!Number.isFinite(value)) return { ok: false, error: "result is not a finite number (check for division by zero or a log of a negative)" };
    // 12 significant figures, without float noise like 0.30000000000000004
    const text = String(Number(value.toPrecision(12)));
    return { ok: true, value: Number(text), text };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
