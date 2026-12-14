// ============================================================
//  Skolo — the AI call, shared by WhatsApp and the web app
//  Accuracy fixes from the "Skolo Accuracy & Fix Route" test (44/50):
//   1. Low temperature (0.2) so working is consistent.
//   2. Calculation questions can go to a stronger model (SKOLO_STEM_MODEL).
//   3. A calculator tool, so the model stops guessing 1.01^240.
//   4. A self-check rule for final numbers.
//   5. More room (1200 output tokens) + "be concise", so answers don't cut off.
//   6. Honesty on heavy numbers instead of a confident wrong figure.
//  Models are env vars, so you can switch them in Vercel without code.
//  19 Dec 2026: OpenAI retires gpt-4o and gpt-4o-mini on 14 Jan 2027 and
//  names gpt-6-luna as the replacement, so both defaults use it now.
//  GPT-6 models only take tools in Chat Completions with reasoning_effort
//  "none", and "none" also keeps temperature allowed, so it's sent for them.
// ============================================================

import { calculate } from "./_calc.js";

const BASE_MODEL = process.env.SKOLO_MODEL || "gpt-6-luna";
const STEM_MODEL = process.env.SKOLO_STEM_MODEL || "gpt-6-luna";
const REASONING_EFFORT = process.env.SKOLO_REASONING_EFFORT || "none";
const TEMPERATURE = Number(process.env.SKOLO_TEMPERATURE || 0.2);
const MAX_TOKENS = Number(process.env.SKOLO_MAX_TOKENS || 1200);
const MAX_TOOL_ROUNDS = 6;

export const ACCURACY_RULES = `

## ACCURACY RULES (these override anything above about calculations)
- You have a "calculate" tool. Use it for EVERY numeric step that isn't trivial: powers (e.g. 1.01^240), roots, trig, logs, powers of ten, and any multiplication or division with awkward numbers. Never do these in your head. Trig in the tool uses DEGREES.
- Write scientific notation for the tool as 3e-6 (= 3 x 10^-6). Convert all units (µC, cm, km, g) to SI or to the unit the question asks for BEFORE calculating.
- Before you state a final number, check it: recompute it a second way with the tool (substitute back, or estimate the order of magnitude). If the two disagree, find the mistake first.
- Map work: real distance = map distance (cm) x scale ÷ 100 gives metres. Gradient = vertical interval ÷ horizontal equivalent, both in metres, written as 1 : n.
- Organic naming (IUPAC): find the longest chain that contains the functional group, number it from the end nearest the functional group, then name substituents. Recount the carbons before you answer.
- Keep the working concise (one short line per step) so the full solution AND the final answer always fit. Always end with the final answer, with units, on its own line.
- If you are not sure of a figure, say so honestly and ask the learner to confirm the final number on their calculator. Never present a guess as certain.`;

const CALC_TOOL = {
  type: "function",
  function: {
    name: "calculate",
    description:
      "Evaluate an arithmetic expression exactly. Operators + - * / ^ and brackets; numbers like 3e-6; constants pi, e; functions sqrt, cbrt, abs, sin, cos, tan, asin, acos, atan (all in DEGREES), log (base 10), ln, exp, round(x, dp). Use * for every multiplication.",
    parameters: {
      type: "object",
      properties: {
        expression: { type: "string", description: "e.g. 500000*0.01/(1-1.01^-240)" },
      },
      required: ["expression"],
    },
  },
};

// Words and patterns that mean "this needs working with numbers".
const CALC_WORDS =
  /\b(calculat\w*|solve|determine|work out|evaluate|simplify|differentiat\w*|derivative|first principles|integrat\w*|equation|formula|instal+ment|interest|loan|annuity|depreciat\w*|gradient|scale|distance|area|volume|perimeter|probability|variance|deviation|average|median|sin|cos|tan|cosine|sine rule|velocity|speed|acceleration|force|momentum|impulse|energy|power|work done|current|voltage|resistance|emf|frequency|wavelength|doppler|photoelectric|charge|coulomb|mol\w*|concentration|iupac|compound|ph|kc|ka|mass|yield|percentage|exchange rate|vat|budget|tariff)\b/i;
const MATHY = /[0-9]\s*[-+*/^x×÷=]\s*[0-9(]|[0-9]+\s*(m\/s|km|cm|mm|kg|g|n|j|w|v|a|ω|ohm|hz|mol|dm|°|%|r)\b|\^|√|\b\d+(\.\d+)?\s*e[-+]?\d+\b/i;

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((p) => p.type === "text").map((p) => p.text).join(" ");
  return "";
}

// Decide which model to use for this turn. Photos are usually written
// maths/science questions, so they go to the stronger model too.
export function needsStemModel(messages) {
  const last = [...messages].reverse().find((m) => m.role === "user");
  if (!last) return false;
  if (Array.isArray(last.content) && last.content.some((p) => p.type === "image_url")) return true;
  const t = textOf(last.content);
  return CALC_WORDS.test(t) || MATHY.test(t);
}

async function callOpenAI(body, fetchImpl) {
  const resp = await fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify(body),
  });
  const data = await resp.json();
  if (data.error) throw new Error("OpenAI: " + (data.error.message || JSON.stringify(data.error)));
  return data;
}

// messages: full chat, system prompt first. Returns
// { text, model, truncated, toolCalls }.
export async function askSkolo(messages, { fetchImpl = fetch, model } = {}) {
  const chosen = model || (needsStemModel(messages) ? STEM_MODEL : BASE_MODEL);
  const convo = messages.map((m, i) =>
    i === 0 && m.role === "system" ? { ...m, content: m.content + ACCURACY_RULES } : m
  );
  let toolCalls = 0;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const lastRound = round === MAX_TOOL_ROUNDS;
    const data = await callOpenAI(
      {
        model: chosen,
        messages: convo,
        temperature: TEMPERATURE,
        max_completion_tokens: MAX_TOKENS,
        // gpt-4.x models reject reasoning_effort; newer ones need "none" for tools
        ...(/^gpt-4/.test(chosen) ? {} : { reasoning_effort: REASONING_EFFORT }),
        // on the last round, force a written answer
        ...(lastRound ? {} : { tools: [CALC_TOOL], tool_choice: "auto" }),
      },
      fetchImpl
    );
    const choice = data.choices?.[0] || {};
    const msg = choice.message || {};
    const calls = msg.tool_calls || [];
    if (calls.length && !lastRound) {
      convo.push({ role: "assistant", content: msg.content || null, tool_calls: calls });
      for (const c of calls) {
        let expr = "";
        try { expr = JSON.parse(c.function?.arguments || "{}").expression; } catch {}
        const r = calculate(expr);
        toolCalls++;
        convo.push({
          role: "tool",
          tool_call_id: c.id,
          content: r.ok ? r.text : `ERROR: ${r.error}`,
        });
      }
      continue;
    }
    return {
      text: (msg.content || "…").trim(),
      model: chosen,
      truncated: choice.finish_reason === "length",
      toolCalls,
    };
  }
  return { text: "…", model: chosen, truncated: false, toolCalls };
}
