// ============================================================
//  Skolo — worked maths as a picture
//  WhatsApp text can't show stacked fractions, roots or raised powers, so an
//  answer that needs them is typeset like a textbook page and sent as PNGs.
//  Text and maths both become vector outlines, so no system fonts are needed.
// ============================================================

import fs from "fs";
import path from "path";
import opentype from "opentype.js";
import { Resvg } from "@resvg/resvg-js";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import "mathjax-full/js/input/tex/ams/AmsConfiguration.js";
import "mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js";
import "mathjax-full/js/input/tex/mhchem/MhchemConfiguration.js";
import "mathjax-full/js/input/tex/noundefined/NoUndefinedConfiguration.js";

const W = 1080;            // picture width in px
const PAD = 64;
const COL = W - PAD * 2;
const MAX_H = 1500;        // taller pictures get cropped in the chat preview
const FS = 38;             // text size
const LINE_GAP = 16;
const INK = "#0B2A20", PAPER = "#F1F6F2", TICK = "#16794F", YELLOW = "#FFC93C";

const loadFont = (weight) => {
  const b = fs.readFileSync(path.join(process.cwd(), "api", "fonts", `plus-jakarta-sans-latin-${weight}-normal.woff`));
  return opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
let fonts;
const font = (bold) => (fonts ||= { false: loadFont(400), true: loadFont(700) })[!!bold];

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const doc = mathjax.document("", {
  InputJax: new TeX({
    packages: ["base", "ams", "boldsymbol", "mhchem", "noundefined"],
    formatError: (_, e) => { throw e; }, // a formula we can't typeset -> use the text version
  }),
  OutputJax: new SVG({ fontCache: "none" }),
});

// Typeset one formula. Sizes come back in px; y runs down from the baseline.
function typeset(tex, display, size = FS * 1.08) {
  const node = doc.convert(tex, { display, em: 16, ex: 8, containerWidth: 1e6 });
  const svg = adaptor.firstChild(node);
  const [x, y, w, h] = adaptor.getAttribute(svg, "viewBox").split(/\s+/).map(Number);
  const k = size / 1000;
  return { math: true, inner: adaptor.innerHTML(svg), x, k, w: w * k, up: -y * k, down: (y + h) * k };
}

// ---- which answers need a picture ----
const MATHS = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<!\\)\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/g;
export function needsPicture(text) {
  return [...String(text || "").matchAll(MATHS)].some((m) =>
    /\\(?:[dt]?frac|sqrt|sum|int|prod|lim|begin|binom|overline)(?![a-zA-Z])|\^\s*\{[^}]{3,}\}/.test(m[1] ?? m[2] ?? m[3] ?? m[4]));
}

// ---- answer text -> blocks: { indent, bold, items: [...] } or { display: tex } ----
function parse(text) {
  const store = [];
  const keep = (tex, display) => `\u0001${store.push({ tex: tex.trim(), display }) - 1}\u0001`;
  let t = String(text).replace(/\r/g, "").replace(/[\u0000\u0001]/g, "")
    .replace(MATHS, (_, a, b, c, d) => (a ?? b) !== undefined ? `\n${keep(a ?? b, true)}\n` : keep(c ?? d, false))
    .replace(/\[correct\][ \t]*/gi, "✓ ");
  if (/\\[a-zA-Z]{2,}|\$\$/.test(t)) throw new Error("maths outside dollar signs");

  const blocks = [];
  let gap = false;
  let marker = "";                       // "1." left alone when its formula moved to a new line
  for (const raw of t.split("\n")) {
    let line = raw.trim();
    if (!line) { gap = true; continue; }
    if (/^([-*_])\1{2,}$/.test(line)) { gap = true; continue; }
    const only = line.match(/^\u0001(\d+)\u0001$/);
    if (only && store[+only[1]].display) {
      blocks.push({ display: store[+only[1]].tex, gap, marker }); marker = ""; gap = false; continue;
    }
    if (/^[*_.,;:]+$/.test(line)) continue; // punctuation stranded after a formula
    if (/^\d+[.)]$/.test(line)) { marker = line; continue; }
    if (marker) { line = `${marker} ${line}`; marker = ""; }
    let bold = false, bullet = "";
    const head = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (head) { bold = true; line = head[1]; }
    const li = line.match(/^(?:([-•])|\*(?=\s)|(\d+[.)]))\s+(.*)$/);
    if (li) { bullet = li[2] || "•"; line = li[3]; }
    blocks.push({ bullet, gap, runs: inline(line, bold, store) });
    gap = false;
  }
  return blocks;
}

function inline(line, bold, store) {
  const runs = [];
  let b = bold;
  for (const part of line.split(/(\u0001\d+\u0001|\*+)/)) {
    if (!part) continue;
    if (/^\*+$/.test(part)) { b = bold || !b; continue; }
    const m = part.match(/^\u0001(\d+)\u0001$/);
    if (m) runs.push({ tex: store[+m[1]].tex });
    else runs.push({ text: part.replace(/(^|\s)_([^_]+)_(?=\W|$)/g, "$1$2"), bold: b });
  }
  return runs;
}

// Symbols the text font lacks (θ, →, ∠ ...) are borrowed from the maths font.
const SYMBOL_TEX = { "✓": "\\checkmark", "→": "\\to", "⇒": "\\Rightarrow", "∴": "\\therefore", "∠": "\\angle", "≈": "\\approx", "≤": "\\le", "≥": "\\ge", "≠": "\\ne", "△": "\\triangle", "√": "\\surd", "∞": "\\infty", "⇌": "\\rightleftharpoons", "⊥": "\\perp", "∥": "\\parallel", "₂": "{}_2", "₃": "{}_3", "₄": "{}_4",
  α: "\\alpha", β: "\\beta", γ: "\\gamma", δ: "\\delta", ε: "\\varepsilon", θ: "\\theta", λ: "\\lambda", μ: "\\mu", π: "\\pi", ρ: "\\rho", σ: "\\sigma", φ: "\\phi", ω: "\\omega", Δ: "\\Delta", Σ: "\\Sigma", Ω: "\\Omega" };
const PLAIN = { "\u2212": "-", "\u2011": "-", "\u00a0": " ", "\u202f": " ", "\u2009": " " };

function pieces(text, bold) {
  const f = font(bold), out = [];
  let buf = "";
  const flush = () => { if (buf) { const s = buf; buf = ""; out.push({ s, bold, w: f.getAdvanceWidth(s, FS), up: FS * 0.8, down: FS * 0.25 }); } };
  for (const c0 of text) {
    const c = f.charToGlyphIndex(c0) ? c0 : PLAIN[c0] ?? c0;
    if (f.charToGlyphIndex(c)) { buf += c; continue; }
    flush();
    if (SYMBOL_TEX[c]) out.push({ ...typeset(SYMBOL_TEX[c], false), color: c === "✓" ? TICK : INK });
    // anything else (emoji) is left out of the picture
  }
  flush();
  return out;
}

// Split a long formula at its top-level = signs so it stays readable.
function splitEquals(tex) {
  const parts = [""];
  let depth = 0;
  for (let i = 0; i < tex.length; i++) {
    const cmd = tex.slice(i).match(/^\\(?:[a-zA-Z]+|.)/)?.[0];
    if (cmd) {
      if (cmd === "\\left" || cmd === "\\begin") depth++;
      if (cmd === "\\right" || cmd === "\\end") depth--;
      if (depth === 0 && /^\\(?:Rightarrow|implies|approx|qquad)$/.test(cmd) && parts.at(-1).trim()) parts.push("");
      parts[parts.length - 1] += cmd; i += cmd.length - 1; continue;
    }
    if (tex[i] === "{") depth++;
    if (tex[i] === "}") depth--;
    if (tex[i] === "=" && depth === 0 && parts.at(-1).trim()) parts.push("");
    parts[parts.length - 1] += tex[i];
  }
  return parts;
}

function displayRows(tex, room) {
  const whole = typeset(tex, true);
  if (whole.w <= room) return [whole];
  const rows = [];
  let cur = "";
  for (const p of splitEquals(tex)) {
    if (cur && typeset(cur + p, true).w > room) { rows.push(cur); cur = p; } else cur += p;
  }
  rows.push(cur);
  return rows.map((r) => {
    const m = typeset(r, true);
    return m.w <= room ? m : typeset(r, true, FS * 1.08 * (room / m.w)); // last resort: shrink
  });
}

// ---- blocks -> rows of positioned boxes ----
function layout(blocks) {
  const rows = [];
  let indent = 0;
  const push = (boxes, before, extra = {}) => {
    const up = Math.max(FS * 0.8, ...boxes.map((b) => b.up));
    const down = Math.max(FS * 0.25, ...boxes.map((b) => b.down));
    rows.push({ boxes, up, down, before, ...extra });
  };
  for (const bl of blocks) {
    const heading = bl.runs?.length && !bl.bullet && bl.runs.every((r) => r.bold);
    const before = bl.gap ? (heading ? 56 : 34) : LINE_GAP;
    if (bl.display !== undefined) {
      const mk = bl.marker ? pieces(bl.marker, true) : [];
      if (bl.marker) indent = 52;
      displayRows(bl.display, COL - indent - 24).forEach((m, i) => {
        const at = { ...m, at: PAD + indent + 24 };
        push(i === 0 && mk.length ? [{ ...mk[0], at: PAD }, at] : [at], i ? 30 : Math.max(before, 22), { keep: i === 0 });
      });
      continue;
    }
    if (bl.bullet) indent = 52; else if (bl.gap) indent = 0;
    const left = PAD + indent;
    let x = left, line = [], first = true;
    const flush = () => {
      if (first && bl.bullet) line.unshift(...pieces(bl.bullet, /\d/.test(bl.bullet)).map((p) => ({ ...p, at: PAD })));
      if (line.length) push(line, first ? before : 10);
      line = []; x = left; first = false;
    };
    // words = things that must not be split; punctuation sticks to the maths before it
    const words = [];
    for (const r of bl.runs) {
      if (r.tex !== undefined) {
        const m = typeset(r.tex, false);
        const list = m.w <= COL - indent ? [m] : displayRows(r.tex, COL - indent);
        list.forEach((q, i) => { if (i === 0 && words.length && !words.at(-1).space) words.at(-1).items.push(q); else words.push({ items: [q] }); });
      } else {
        for (const tok of r.text.split(/(\s+)/)) {
          if (!tok) continue;
          if (/^\s+$/.test(tok)) { if (words.length) words.push({ space: true, w: font(r.bold).getAdvanceWidth(" ", FS) }); continue; }
          const p = pieces(tok, r.bold);
          if (!p.length) continue;
          if (words.length && !words.at(-1).space) words.at(-1).items.push(...p); else words.push({ items: p });
        }
      }
    }
    for (const w of words) {
      if (w.space) { if (line.length) x += w.w; continue; }
      const ww = w.items.reduce((n, p) => n + p.w, 0);
      if (x + ww > PAD + COL && line.length) flush();
      for (const p of w.items) {
        if (x + p.w > PAD + COL && line.length) flush();
        line.push({ ...p, at: x }); x += p.w;
      }
    }
    flush();
  }
  return rows;
}

// ---- rows -> pictures ----
const TOP = 104, BOTTOM = 56;
const heightOf = (r) => r.up + r.down;

function paginate(rows) {
  const pages = [[]];
  let y = 0;
  rows.forEach((r, i) => {
    const h = r.before + heightOf(r);
    // break early rather than strand a line of text from the formula under it
    const next = rows[i + 1];
    const need = h + (next?.keep ? next.before + heightOf(next) : 0);
    if (pages.at(-1).length && y + need > MAX_H - TOP - BOTTOM) { pages.push([]); y = 0; }
    pages.at(-1).push(r); y += h;
  });
  return pages;
}

function draw(rows, page, total) {
  let y = TOP, body = "";
  rows.forEach((r, i) => {
    y += (i ? r.before : 0) + r.up;
    for (const b of r.boxes) {
      const color = b.color || INK;
      if (b.math) {
        body += `<g transform="translate(${(b.at - b.x * b.k).toFixed(2)} ${y.toFixed(2)}) scale(${b.k})" fill="${color}" stroke="${color}" color="${color}">${b.inner}</g>`;
      } else {
        body += `<path fill="${color}" d="${font(b.bold).getPath(b.s, b.at, y, FS).toPathData(2)}"/>`;
      }
    }
    y += r.down;
  });
  const H = Math.ceil(y + BOTTOM);
  const brand = font(true).getPath("Skolo", PAD, 60, 30).toPathData(2);
  const no = total > 1 ? `${page}/${total}` : "";
  const noPath = no ? font(true).getPath(no, W - PAD - font(true).getAdvanceWidth(no, 28), 60, 28).toPathData(2) : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<rect width="${W}" height="${H}" fill="${PAPER}"/><rect width="${W}" height="12" fill="${YELLOW}"/>` +
    `<path fill="${TICK}" d="${brand}${noPath}"/>${body}</svg>`;
}

// Returns an array of PNG buffers. Throws if anything can't be typeset.
export function answerToPngs(text) {
  const rows = layout(parse(text));
  if (!rows.length) throw new Error("nothing to draw");
  const pages = paginate(rows);
  return pages.map((p, i) =>
    Buffer.from(new Resvg(draw(p, i + 1, pages.length), { font: { loadSystemFonts: false } }).render().asPng()));
}
