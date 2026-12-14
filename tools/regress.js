// ============================================================
//  Skolo — 50-question accuracy regression test
//  Runs every question in tools/questions.json through the SAME brain
//  the bot uses (api/_ai.js + api/system_prompt.txt), auto-checks the
//  final numbers where it can, and writes tools/regress-report.md for
//  you to finish grading by hand against the memos.
//
//  Baseline (10 Dec 2026, gpt-4o-mini, no calculator): 44/50.
//  Target before paid marketing: 48/50 or better.
//
//  Run from the repo folder (costs a little OpenAI credit, ~50 calls):
//    OPENAI_API_KEY=sk-... node tools/regress.js
//  Windows PowerShell:
//    $env:OPENAI_API_KEY="sk-..."; node tools/regress.js
//  Only some questions:   node tools/regress.js 3 15 22 27 42 2
// ============================================================

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { askSkolo } from "../api/_ai.js";

const root = process.cwd();
const SYSTEM_PROMPT = fs.readFileSync(path.join(root, "api", "system_prompt.txt"), "utf8");
const QUESTIONS = JSON.parse(fs.readFileSync(path.join(root, "tools", "questions.json"), "utf8"));

// Pull every number out of an answer: handles "R5 505,45", "10 880",
// "3.375", "-22", "2,30 × 10^-19" (mantissa only).
export function numbersIn(text) {
  const t = String(text).replace(/ /g, " ").replace(/−/g, "-");
  const re = /-?\d{1,3}(?: \d{3})+(?:[.,]\d+)?|-?\d+(?:[.,]\d+)?/g;
  return (t.match(re) || []).map((s) => parseFloat(s.replace(/ /g, "").replace(",", ".")));
}

export function autoCheck(q, answer) {
  const notes = [];
  let pass = true;
  if (q.expect) {
    const found = numbersIn(answer);
    for (const v of q.expect) {
      const tol = q.tol ?? Math.max(0.011, Math.abs(v) * 0.002);
      const hit = found.some((n) => Math.abs(n - v) <= tol);
      if (!hit) { pass = false; notes.push(`missing ${v}`); }
    }
  }
  if (q.pattern && !new RegExp(q.pattern, "i").test(answer)) {
    pass = false;
    notes.push(`pattern /${q.pattern}/ not found`);
  }
  const checked = !!(q.expect || q.pattern);
  return { checked, pass: checked ? pass : null, notes };
}

async function run() {
  const only = process.argv.slice(2).map(Number).filter(Boolean);
  const qs = only.length ? QUESTIONS.filter((q) => only.includes(q.id)) : QUESTIONS;
  if (!process.env.OPENAI_API_KEY) {
    console.error("Set OPENAI_API_KEY first (see the top of this file).");
    process.exit(1);
  }
  const results = [];
  let i = 0;
  async function worker() {
    while (i < qs.length) {
      const q = qs[i++];
      let r;
      try {
        r = await askSkolo([
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: q.q },
        ]);
      } catch (e) {
        r = { text: "ERROR: " + e.message, model: "?", truncated: false, toolCalls: 0 };
      }
      const c = autoCheck(q, r.text);
      results.push({ q, r, c });
      const mark = c.pass === null ? "?" : c.pass ? "✓" : "✗";
      console.log(`${mark} Q${q.id} ${q.subj} [${r.model}, ${r.toolCalls} calc${r.truncated ? ", CUT OFF" : ""}] ${c.notes.join("; ")}`);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  results.sort((a, b) => a.q.id - b.q.id);

  const auto = results.filter((x) => x.c.checked);
  const passed = auto.filter((x) => x.c.pass).length;
  const cut = results.filter((x) => x.r.truncated).length;
  const lines = [
    `# Skolo regression run, ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
    "",
    `Auto-checked: ${passed}/${auto.length} passed. Cut off: ${cut}. ${results.length - auto.length} need grading by hand (marked ?).`,
    "Baseline 10 Dec 2026: 44/50. Target: 48/50 or better.",
    "",
  ];
  for (const { q, r, c } of results) {
    const mark = c.pass === null ? "? grade by hand" : c.pass ? "✓ auto-pass" : "✗ auto-fail: " + c.notes.join("; ");
    lines.push(`## Q${q.id} · ${q.subj} · ${mark}`, "", `**Question:** ${q.q}`, "", `**Memo:** ${q.memo}`, "",
      `**Model:** ${r.model}, calculator used ${r.toolCalls}x${r.truncated ? ", CUT OFF" : ""}`, "", r.text, "", "---", "");
  }
  const out = path.join(root, "tools", "regress-report.md");
  fs.writeFileSync(out, lines.join("\n"));
  console.log(`\nAuto-checked ${passed}/${auto.length}. Report: ${out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run();
}
