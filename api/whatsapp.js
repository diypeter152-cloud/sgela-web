// ============================================================
//  SGELA AI — WhatsApp bot (Meta WhatsApp Cloud API)
//  GET  /api/whatsapp -> webhook verification handshake
//  POST /api/whatsapp -> handle a student's message (text OR photo)
//
//  Features: 7-day free trial per number, PayFast pay-by-link gating,
//  photo reading (vision), short per-student memory. Same Skolo brain.
//
//  Env (Vercel): WHATSAPP_VERIFY_TOKEN, WHATSAPP_TOKEN, WHATSAPP_PHONE_ID,
//  OPENAI_API_KEY, UPSTASH_REDIS_REST_* , PAYFAST_* (already set)
// ============================================================

import fs from "fs";
import path from "path";
import { kvConfigured, kvGet, kvSet, kvDel, kvIncr } from "./_kv.js";
import { getUser, bumpCount, savePatch, FREE_QUESTIONS, setReferredBy, REF_GOAL } from "./_wauser.js";
import { consentGate } from "./_consent.js";
import { webAppLink } from "./_auth.js";
import { askSkolo as askModel } from "./_ai.js";

const SYSTEM_PROMPT = fs.readFileSync(
  path.join(process.cwd(), "api", "system_prompt.txt"),
  "utf8"
);
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "";
const WA_TOKEN = process.env.WHATSAPP_TOKEN || "";
const WA_PHONE_ID = process.env.WHATSAPP_PHONE_ID || "";

// Raise the serverless timeout so a photo (vision) call and a few
// calculator rounds have room to finish.
export const maxDuration = 60;

export default async function handler(req, res) {
  // 1. Webhook verification (Meta calls once on connect)
  if (req.method === "GET") {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    if (mode === "subscribe" && token && token === VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send("Forbidden");
  }
  if (req.method !== "POST") return res.status(405).end();

  // Do the work FIRST, then ack. On Vercel the function can be frozen the
  // moment the response is sent, so acking early drops the reply.
  try {
    await handleMessage(req);
  } catch (e) {
    console.error("whatsapp handler error", e);
  }
  try { res.status(200).end(); } catch {}
}

async function handleMessage(req) {
  const value = req.body?.entry?.[0]?.changes?.[0]?.value;
  const message = value?.messages?.[0];
  if (!message) return;
  const from = message.from;
  if (!from) return;

  // ---- de-dupe: Meta re-delivers if we're slow; answer each message once ----
  if (kvConfigured() && message.id) {
    try {
      const seen = await kvGet(`waseen:${message.id}`);
      if (seen) return;
      await kvSet(`waseen:${message.id}`, "1", 600);
    } catch {}
  }

  {
    // ---- gating ----
    const user = await getUser(from);
    const origin = `https://${req.headers.host}`;

    // ---- age / parent consent: nothing goes further until this is settled ----
    const gate = consentGate(user, message, origin);
    if (gate) {
      try {
        if (gate.patch) await savePatch(from, user, gate.patch);
        if (gate.forget) await kvDel(`wa:${from}`);
      } catch (e) {
        console.error("consent save", e);
        await sendWhatsApp(from, "I couldn't save that just now. Please try again in a few minutes 🙏");
        return;
      }
      if (gate.buttons) await sendButtons(from, gate.text, gate.buttons);
      else await sendWhatsApp(from, gate.text);
      return;
    }

    // ---- referral: "code" command + entering a friend's code (text only) ----
    if (message.type === "text") {
      const up = (message.text?.body || "").trim().toUpperCase();
      if (["CODE", "MY CODE", "REFER", "REFERRAL", "INVITE"].includes(up)) {
        const need = REF_GOAL - ((user.refCount || 0) % REF_GOAL);
        await sendWhatsApp(
          from,
          `🎁 *Your Skolo referral code: ${user.refCode}*\n\nShare it! When *${REF_GOAL} friends subscribe* with your code, you get a *FREE month* 🎉\n\nSo far: ${user.refCount || 0} referral${(user.refCount || 0) === 1 ? "" : "s"} — ${need} more to your next free month.`
        );
        return;
      }
      if (/^SK[A-Z0-9]{4}$/.test(up) && up !== (user.refCode || "")) {
        const r = await setReferredBy(from, up);
        const replies = {
          ok: `✅ Code *${up}* accepted — you're backing a friend! When you subscribe, they get credit. Now ask me anything 📚`,
          self: `😅 That's your *own* code! Share it with friends instead — ${REF_GOAL} subscribe and you get a free month.`,
          already: `You've already used a referral code 👍 Ask me anything!`,
          unknown: `Hmm, I don't recognise that code. Double-check and resend, or just ask me a question 📚`,
        };
        await sendWhatsApp(from, replies[r] || replies.unknown);
        return;
      }
    }

    if (user.state === "expired") {
      const link = `${origin}/api/pay-wa?n=${encodeURIComponent(from)}`;
      const returning = user.paidUntil && user.paidUntil > 0; // has subscribed before
      const msg = returning
        ? `Your Skolo subscription has ended. 🎓\n\nRenew to keep your Matric tutor — Maths, Sciences, Geography, English & Afrikaans — for *R50/month*.\n\nTap to renew (card or instant EFT):\n${link}\n\nOnce you've paid, message me again and we're back. 💪`
        : `🎓 That's your *3 free questions* done — hope Skolo's already helping!\n\nKeep your own *private* Matric tutor — Maths, Sciences, Geography, English & Afrikaans — in your pocket 24/7, for just *R50/month* (about 2 kotas, cheaper than one tutoring session).\n\n💡 Ask anything, text or photo, day or night.\n\n👉 Tap to subscribe (card or instant EFT):\n${link}\n\nPay once, message me, and we're in. Let's get those marks 💪`;
      const ref = `\n\n🎁 *Or get it free:* share your code *${user.refCode}* — when ${REF_GOAL} friends subscribe with it, your next month is on us.`;
      const terms = `\n\n_By subscribing you agree to our Terms & Privacy Policy:_\n${origin}/terms.html`;
      await sendWhatsApp(from, msg + ref + terms);
      try { await kvIncr("stat:prompts"); } catch {} // funnel: pay prompts shown
      return;
    }

    // ---- "WEB": a subscriber's private link to the web app ----
    if (message.type === "text" && /^(web|web ?app|website|browser)$/i.test((message.text?.body || "").trim())) {
      await sendWhatsApp(from, user.state === "paid"
        ? `💻 *Skolo in your browser*\n\nThis link opens Skolo with your subscription already unlocked. It's private, so please don't share it:\n${webAppLink(origin, user.paidUntil)}\n\nSave this message in case WhatsApp is ever down.`
        : `💻 The web app link is for subscribers. Ask me your question here, or subscribe first:\n${origin}/api/pay-wa?n=${encodeURIComponent(from)}`);
      return;
    }

    // ---- build the question (text or photo) ----
    let userContent = null;      // string or vision-style array
    let plainForMemory = "";

    if (message.type === "text") {
      plainForMemory = (message.text?.body || "").trim();
      if (!plainForMemory) return;
      userContent = plainForMemory;
    } else if (message.type === "image") {
      const b64 = await fetchWhatsAppImage(message.image?.id);
      if (!b64) {
        await sendWhatsApp(from, "I couldn't open that image — try sending it again, or type the question out 🙏");
        return;
      }
      const caption = (message.image?.caption || "").trim();
      plainForMemory = caption ? `[photo] ${caption}` : "[photo of a question]";
      userContent = [
        { type: "text", text: caption || "Here's a photo of a question I'm stuck on. Please read it and help me solve it, step by step the CAPS way." },
        { type: "image_url", image_url: { url: `data:${message.image?.mime_type || "image/jpeg"};base64,${b64}` } },
      ];
    } else {
      // voice notes, stickers, etc. — gently steer
      await sendWhatsApp(from, "Send me a question as *text* or a *photo* of it and I'll help you solve it 📚");
      return;
    }

    // ---- short memory (text only; images are one-shot) ----
    let history = [];
    if (kvConfigured()) {
      try { const raw = await kvGet(`wa:${from}`); if (raw) history = JSON.parse(raw); } catch {}
    }
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      ...history,
      { role: "user", content: userContent },
    ];

    const answer = await askSkolo(messages);

    // save memory as plain text so it stays small
    history.push({ role: "user", content: plainForMemory });
    history.push({ role: "assistant", content: answer });
    if (kvConfigured()) {
      try { await kvSet(`wa:${from}`, JSON.stringify(history.slice(-12)), 30 * 24 * 3600); } catch {} // remember the student (name, context) for ~30 days
    }

    // free-question nudge on the way out
    let suffix = "";
    if (user.state === "trial") {
      const remainingAfter = FREE_QUESTIONS - ((user.msgCount || 0) + 1); // after this answer
      const payLink = `${origin}/api/pay-wa?n=${encodeURIComponent(from)}`;
      if (remainingAfter <= 0) {
        suffix = `\n\n👋 That was your last *free question*! Loving Skolo? Keep your private tutor — all subjects, 24/7 — for just *R50/month* (about 2 kotas):\n${payLink}`;
      } else {
        suffix = `\n\n✨ ${remainingAfter} free question${remainingAfter === 1 ? "" : "s"} left.`;
      }
    }

    if (!(await sendAsPictures(from, answer, suffix.trim()))) {
      await sendWhatsApp(from, plainForWhatsApp(answer) + suffix);
    }
    await bumpCount(from, user);
  }
}

// ---- OpenAI (vision-capable) — see _ai.js for the accuracy fixes ----
async function askSkolo(messages) {
  try {
    const r = await askModel(messages);
    if (r.truncated) {
      return r.text + "\n\n(I ran out of space there. Reply *continue* and I'll finish the working.)";
    }
    return r.text;
  } catch (e) { console.error("askSkolo", e); return "Eish, I hit a snag there. Try again in a sec 🙏"; }
}

// ---- download a WhatsApp image and return base64 ----
async function fetchWhatsAppImage(mediaId) {
  if (!mediaId) return null;
  try {
    const meta = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
      headers: { Authorization: `Bearer ${WA_TOKEN}` },
    }).then((r) => r.json());
    if (!meta.url) return null;
    const buf = await fetch(meta.url, { headers: { Authorization: `Bearer ${WA_TOKEN}` } })
      .then((r) => r.arrayBuffer());
    return Buffer.from(buf).toString("base64");
  } catch (e) { console.error("fetchWhatsAppImage", e); return null; }
}

// ---- WhatsApp can't render LaTeX, so turn answers into plain text ----
// The shared system prompt asks for LaTeX because the web app renders it.
// $$\frac{9}{8}$$ becomes 9/8, x^2 becomes x², and markers such as
// [correct] and ** are removed or changed to WhatsApp's own *bold*.
const LATEX_SYMBOLS = {
  times: " × ", div: " ÷ ", cdot: "·", pm: " ± ", mp: " ∓ ", ast: "*",
  approx: " ≈ ", neq: " ≠ ", ne: " ≠ ", le: " ≤ ", leq: " ≤ ", ge: " ≥ ", geq: " ≥ ",
  lt: " < ", gt: " > ", equiv: " ≡ ", sim: " ~ ", propto: " ∝ ", cong: " ≅ ",
  to: " → ", rightarrow: " → ", longrightarrow: " → ", leftarrow: " ← ", Rightarrow: " ⇒ ",
  implies: " ⇒ ", Leftrightarrow: " ⇔ ", iff: " ⇔ ", rightleftharpoons: " ⇌ ", leftrightarrow: " ↔ ",
  infty: "∞", circ: "°", degree: "°", angle: "∠", triangle: "△", parallel: " ∥ ", perp: " ⊥ ",
  therefore: "∴ ", because: "∵ ", in: " ∈ ", notin: " ∉ ", cup: " ∪ ", cap: " ∩ ", mid: " | ",
  subset: " ⊂ ", emptyset: "∅", ldots: "...", dots: "...", cdots: "...", prime: "'", ell: "ℓ",
  quad: "  ", qquad: "  ", checkmark: "✓", partial: "∂",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", eta: "η",
  theta: "θ", vartheta: "θ", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", pi: "π", rho: "ρ",
  sigma: "σ", tau: "τ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};
const LATEX_FUNCS = new Set(["sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "log", "ln", "exp", "max", "min", "lim", "sum", "prod", "int"]);
const LATEX_BIG = { sum: "Σ", prod: "Π", int: "∫" };
const LATEX_IGNORE = new Set(["left", "right", "big", "Big", "bigg", "Bigg", "displaystyle", "textstyle", "limits", "nolimits"]);
const LATEX_UNWRAP = new Set(["text", "textbf", "textit", "textrm", "mathrm", "mathbf", "mathit", "mathsf", "operatorname", "boxed", "ce", "vec", "mathbb", "overline", "underline", "overrightarrow"]);
const LATEX_ACCENT = { bar: "\u0304", hat: "\u0302", widehat: "\u0302" };
const SUPERS = { 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹", "+": "⁺", "-": "⁻", "−": "⁻", n: "ⁿ" };
const SUBS = "₀₁₂₃₄₅₆₇₈₉";

// One number, or one symbol with an optional index: safe without brackets.
const ATOM = /^(?:\d+(?: \d{3})*(?:[.,]\d+)?|[\p{L}∞](?:_[\p{L}\d]+)?[₀-₉⁰¹²³⁴-⁹]*|d[a-z])°?$/u;
// The next bit of LaTeX would be multiplied onto what we just wrote.
const JOINS_NEXT = /^\s*(?:[\p{L}\d([{^]|\\(?:[dt]?frac|sqrt|left|sin|cos|tan|log|ln|Delta|alpha|beta|theta|lambda|pi|mu|omega)(?![a-zA-Z]))/u;

function latexToPlain(s) {
  let out = "";
  let i = 0;
  let gap = false; // put a space before the next letter: "sin" + "x", "v_i" + "Δt"

  const add = (piece) => {
    if (!piece) return;
    if (gap && /^[\p{L}\d√∞]/u.test(piece)) out += " ";
    gap = false;
    out += piece;
  };
  // raw text of a {...} group starting at i (or to the end if it was cut off)
  const group = () => {
    let depth = 0;
    const start = i + 1;
    for (; i < s.length; i++) {
      if (s[i] === "\\") { i++; continue; }
      if (s[i] === "{") depth++;
      else if (s[i] === "}" && --depth === 0) return s.slice(start, i++);
    }
    return s.slice(start);
  };
  // the next argument: a group, a command, or a single character
  const arg = () => {
    while (s[i] === " ") i++;
    if (i >= s.length) return "";
    if (s[i] === "{") return latexToPlain(group()).trim();
    if (s[i] === "\\") {
      const start = i;
      const name = (s.slice(i + 1).match(/^[a-zA-Z]+/) || [s[i + 1] || ""])[0];
      i += 1 + name.length;
      while (s[i] === "{") group();
      return latexToPlain(s.slice(start, i)).trim();
    }
    return s[i++];
  };
  const option = () => {
    if (s[i] !== "[") return "";
    const end = s.indexOf("]", i);
    if (end < 0) return "";
    const v = s.slice(i + 1, end);
    i = end + 1;
    return v;
  };

  while (i < s.length) {
    const c = s[i];
    if (c === "{") { add(latexToPlain(group())); continue; }
    if (c === "}") { i++; continue; }
    if (c === "&" || c === "~") { i++; out += " "; continue; }

    if (c === "^") {
      i++;
      const a = arg();
      out = out.trimEnd();
      if (a === "°" || a === "'") out += a;
      else if (a && [...a].every((ch) => SUPERS[ch])) out += [...a].map((ch) => SUPERS[ch]).join("");
      else if (a) out += [...a].length === 1 ? `^${a}` : `^(${a})`;
      continue;
    }
    if (c === "_") {
      i++;
      const a = arg();
      out = out.trimEnd();
      if (/^\d+$/.test(a)) out += [...a].map((d) => SUBS[d]).join("");
      else if (a) { out += `_${a}`; gap = true; }
      continue;
    }

    if (c !== "\\") { i++; add(c); continue; }

    const name = (s.slice(i + 1).match(/^[a-zA-Z]+/) || [""])[0];
    if (!name) {
      const ch = s[i + 1] || "";
      i += 2;
      if (ch === "\\") { option(); out += "\n"; }
      else if (/[,;: ]/.test(ch)) out += " ";
      else if (/[%$#&_{}|]/.test(ch)) add(ch);
      continue; // \! and delimiters such as \( are dropped
    }
    i += 1 + name.length;

    if (/^[dt]?frac$/.test(name)) {
      const top = arg();
      const bottom = arg();
      const wrap = (v, ok) => (ok || !v ? v : `(${v})`);
      let f = wrap(top, ATOM.test(top.replace(/^[-−]/, "")) || /^[\p{L}\d₀-₉²³]+$/u.test(top)) + "/" + wrap(bottom, ATOM.test(bottom));
      const mixed = /\d$/.test(out) && /^\d+\/\d+$/.test(f);
      if (mixed) out += " ";
      else if (/[\p{L}\d)₀-₉⁰-⁹²³]$/u.test(out) || JOINS_NEXT.test(s.slice(i))) f = `(${f})`;
      add(f);
    } else if (name === "sqrt") {
      const n = option();
      const v = arg();
      const root = n === "" || n === "2" ? "√" : n === "3" ? "∛" : `${[...n].map((ch) => SUPERS[ch] || ch).join("")}√`;
      add(root + (ATOM.test(v) && !JOINS_NEXT.test(s.slice(i)) ? v : `(${v})`));
    } else if (name === "binom") {
      const n = arg();
      add(`(${n} choose ${arg()})`);
    } else if (LATEX_FUNCS.has(name)) {
      if (/[\p{L}\d)₀-₉⁰-⁹²³]$/u.test(out)) out += " ";
      out += LATEX_BIG[name] || name;
      if (name === "lim" || LATEX_BIG[name]) {
        let from = "";
        let upTo = "";
        for (let m; (m = s.slice(i).match(/^\s*([_^])/)); ) {
          i += m[0].length;
          if (m[1] === "_") from = arg(); else upTo = arg();
        }
        if (from || upTo) out += `(${from}${upTo ? ` to ${upTo}` : ""}) `;
      }
      gap = true;
    } else if (name === "begin") {
      const env = group();
      if (env === "array" && s[i] === "{") group();
    } else if (name === "end") {
      group();
    } else if (LATEX_IGNORE.has(name)) {
      if (s[i] === ".") i++; // \right. is an invisible bracket
    } else if (LATEX_UNWRAP.has(name)) {
      const inner = s[i] === "{" ? latexToPlain(group()) : arg();
      add(inner);
    } else if (LATEX_ACCENT[name]) {
      const v = arg();
      add([...v].length === 1 ? v + LATEX_ACCENT[name] : v);
    } else if (Object.hasOwn(LATEX_SYMBOLS, name)) {
      const sym = LATEX_SYMBOLS[name];
      add(sym);
      // "\Delta t": that space only ends the command name
      if (/^[\p{L}∠△]$/u.test(sym)) i += s.slice(i).match(/^ *(?=[\p{L}\d\\])|/u)[0].length;
    } else {
      add(name); // unknown command: keep its name, lose the backslash
    }
  }
  return out;
}

const mathToPlain = (tex) =>
  latexToPlain(tex.replace(/\s*\n\s*/g, " "))
    .replace(/(^|[=(,])( *) ([±∓]) +/g, "$1$2$3") // x = ±6
    .replace(/[ \t]{2,}/g, " ")
    .replace(/([([]) +/g, "$1")
    .replace(/ +([)\],])/g, "$1")
    .replace(/ *\n */g, "\n")
    .trim();

export function plainForWhatsApp(text) {
  // Keep finished maths aside so the bold rules below can't touch it.
  const math = [];
  const keep = (tex) => `\u0000${math.push(mathToPlain(tex)) - 1}\u0000`;
  let t = String(text ?? "").replace(/\r\n/g, "\n").replace(/\u0000/g, "");

  t = t
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => keep(m))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => keep(m))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => keep(m))
    // $...$ on one line, but not prices such as "$50 and $60"
    .replace(/(?<!\\)\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/g, (_, m) => keep(m))
    .replace(/(?<!\\)\$((?:\\.|[^$\\\n])*?\\[a-zA-Z](?:\\.|[^$\\\n])*?)\$/g, (_, m) => keep(m))
    // an answer that was cut off in the middle of a formula
    .replace(/\$\$([^\u0000]*?)(?=\n\n|$)/g, (_, m) => keep(m))
    // LaTeX the model forgot to put in dollar signs
    .replace(/^.*\\(?:[dt]?frac|sqrt|times|text|cdot|circ|boxed|[RL]?rightarrow|[,;]).*$/gm, (line) =>
      line.split(/(\u0000\d+\u0000)/).map((p) => (p.includes("\\") ? latexToPlain(p).replace(/(\S) {2,}/g, "$1 ") : p)).join("")
    );

  t = t
    .replace(/\[correct\][ \t]*/gi, "")
    .replace(/^#{1,6}[ \t]+(.+?)[ \t]*#*$/gm, (_, h) => `*${h.replace(/\*+/g, "")}*`)
    .replace(/\*{2,3}([^*\n]+)\*{2,3}/g, "*$1*")
    .replace(/\*{2,}/g, "");

  return t
    .replace(/\u0000(\d+)\u0000/g, (_, n) => math[+n])
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---- send a message with tap-to-answer buttons (falls back to plain text) ----
async function sendButtons(to, text, buttons) {
  try {
    const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_ID}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${WA_TOKEN}` },
      body: JSON.stringify({
        messaging_product: "whatsapp", to, type: "interactive",
        interactive: {
          type: "button",
          body: { text },
          action: { buttons: buttons.map((b) => ({ type: "reply", reply: b })) },
        },
      }),
    });
    if (r.ok) return;
    console.error("sendButtons", r.status);
  } catch (e) { console.error("sendButtons", e); }
  await sendWhatsApp(to, text);
}

// ---- send worked maths as a typeset picture (real fractions, roots, powers) ----
// Returns false if the answer doesn't need one, or if anything goes wrong, so the
// caller sends the plain-text version instead.
async function sendAsPictures(to, answer, caption) {
  try {
    const { needsPicture, answerToPngs } = await import("./_mathimage.js");
    if (!needsPicture(answer)) return false;
    const graph = `https://graph.facebook.com/v21.0/${WA_PHONE_ID}`;
    const auth = { Authorization: `Bearer ${WA_TOKEN}` };

    // upload every page first, so a failed upload can't leave half an answer
    const ids = await Promise.all(answerToPngs(answer).map(async (png) => {
      const form = new FormData();
      form.append("messaging_product", "whatsapp");
      form.append("type", "image/png");
      form.append("file", new Blob([png], { type: "image/png" }), "skolo.png");
      const r = await fetch(`${graph}/media`, { method: "POST", headers: auth, body: form, signal: AbortSignal.timeout(12000) });
      const { id } = r.ok ? await r.json() : {};
      if (!id) throw new Error("media upload " + r.status);
      return id;
    }));

    for (const [i, id] of ids.entries()) {
      const image = { id };
      if (caption && i === ids.length - 1) image.caption = caption;
      const r = await fetch(`${graph}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "image", image }),
        signal: AbortSignal.timeout(12000),
      });
      if (!r.ok) throw new Error("image send " + r.status);
    }
    return true;
  } catch (e) {
    console.error("sendAsPictures", e);
    return false;
  }
}

// ---- send a WhatsApp text message ----
// WhatsApp rejects texts over 4096 characters, and longer worked answers
// (max_tokens 1200) can pass that, so split on paragraph breaks.
export function splitForWhatsApp(text, limit = 3900) {
  const parts = [];
  let rest = String(text || "");
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf("\n", limit);
    if (cut < limit * 0.5) cut = limit;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

async function sendWhatsApp(to, text) {
  for (const body of splitForWhatsApp(text)) {
    try {
      await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_ID}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${WA_TOKEN}` },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body } }),
      });
    } catch (e) { console.error("sendWhatsApp", e); }
  }
}
