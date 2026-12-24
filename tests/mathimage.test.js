// Run with: npm test
// Answers with fractions, roots or powers go out as typeset pictures.
import test from "node:test";
import assert from "node:assert/strict";
import { needsPicture, answerToPngs } from "../api/_mathimage.js";

process.env.UPSTASH_REDIS_REST_URL = "https://kv.test";
process.env.UPSTASH_REDIS_REST_TOKEN = "x";
process.env.WHATSAPP_PHONE_ID = "1";
process.env.OPENAI_API_KEY = "x";
const { default: handler } = await import("../api/whatsapp.js");

const size = (png) => {
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
};
const FRACTION = "1. Gradient:\n$$m=\\frac{y_2-y_1}{x_2-x_1}$$\n\nSo $m=\\frac12$.";

test("pictures: only answers that need stacked maths get one", () => {
  for (const a of [FRACTION, "$\\sqrt5$", "\\[\\sum_{k=1}^{n} k\\]", "$3^{2x-1}$"]) assert.ok(needsPicture(a), a);
  for (const a of ["Mitosis makes two cells.", "$x=5$ and $x^2=25$", "It costs $50 and $60", "", null]) assert.ok(!needsPicture(a), a);
});

test("pictures: long answers become several pages, none too tall for the chat", () => {
  assert.deepEqual(answerToPngs(FRACTION).length, 1);
  const pages = answerToPngs(Array(12).fill(FRACTION).join("\n\n"));
  assert.ok(pages.length > 1);
  for (const p of pages) { const [w, h] = size(p); assert.equal(w, 1080); assert.ok(h <= 1500, h); }
});

test("pictures: chemistry, matrices, wide formulas, symbols and emoji all draw", () => {
  for (const a of ["$\\ce{2H2 + O2 -> 2H2O}$", "$$\\begin{aligned}x&=1\\\\y&=\\frac{1}{2}\\end{aligned}$$",
    "$$" + "x=\\frac{a+b+c+d}{e+f+g+h}".repeat(8) + "$$", "∠ABC ≈ 55° ∴ θ → 90° 🎉 **done** [correct] $\\frac{1}{2}$", "Ek kry môre 'n ê: $\\frac{1}{2}$"])
    for (const p of answerToPngs(a)) size(p);
});

test("pictures: a cut-off or broken formula is refused, never drawn wrong", () => {
  assert.throws(() => answerToPngs("Good: $\\frac{1}{2}$\n\n$$x=\\frac{1}{"));
  assert.throws(() => answerToPngs("$$\\frac{1}{2$$"));
  assert.throws(() => answerToPngs("\\frac{1}{2} and $\\frac{1}{2}$"));
});

let sent, uploads, fail;
const json = (b, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => b, text: async () => "" });
async function ask(answer) {
  sent = []; uploads = 0;
  const user = JSON.stringify({ msgCount: 0, refCode: "SK1234", consent: { by: "adult", at: "x", v: 1 } });
  globalThis.fetch = async (url, o = {}) => {
    url = String(url);
    if (url.startsWith("https://kv.test")) { const c = JSON.parse(o.body); return json({ result: c[0] === "GET" && c[1].startsWith("wauser") ? user : null }); }
    if (url.includes("openai.com")) return json({ choices: [{ message: { content: answer }, finish_reason: "stop" }] });
    if (url.endsWith("/media")) {
      uploads++;
      assert.equal(o.body.get("messaging_product"), "whatsapp"); assert.equal(o.body.get("file").type, "image/png");
      return fail === "media" ? json({}, false) : json({ id: "pic" + uploads });
    }
    const b = JSON.parse(o.body);
    if (fail === "send" && b.type === "image") return json({}, false);
    sent.push(b); return json({});
  };
  await handler({ method: "POST", headers: { host: "skolo.test" }, body: { entry: [{ changes: [{ value: { messages: [{ from: "27", id: "m" + Math.random(), type: "text", text: { body: "Find the gradient" } }] } }] }] } }, { status() { return this; }, end() {} });
}

test("pictures: the bot sends the picture with the free-question note as its caption", async () => {
  fail = ""; await ask(FRACTION);
  assert.equal(sent.length, 1); assert.equal(sent[0].type, "image"); assert.equal(sent[0].image.id, "pic1");
  assert.match(sent[0].image.caption, /2 free questions left/);
});

test("pictures: ordinary answers stay text, and any failure falls back to text", async () => {
  fail = ""; await ask("Mitosis makes two cells.");
  assert.equal(uploads, 0); assert.match(sent[0].text.body, /Mitosis/);
  for (fail of ["media", "send"]) { await ask(FRACTION); assert.equal(sent.length, 1); assert.match(sent[0].text.body, /1\/2/); }
});
