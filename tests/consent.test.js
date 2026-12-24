// Run with: npm test
// No question may be answered, remembered or sent to OpenAI before consent.
import test from "node:test";
import assert from "node:assert/strict";

process.env.UPSTASH_REDIS_REST_URL = "https://kv.test";
process.env.UPSTASH_REDIS_REST_TOKEN = "x";
process.env.WHATSAPP_PHONE_ID = "1";
process.env.OPENAI_API_KEY = "x";
const { default: handler } = await import("../api/whatsapp.js");

let db, sent, asked, kvDown, buttonsFail, n = 0;
const json = (b, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => b, text: async () => JSON.stringify(b) });
globalThis.fetch = async (url, o = {}) => {
  const body = o.body ? JSON.parse(o.body) : null;
  if (String(url).startsWith("https://kv.test")) {
    if (kvDown && body[0] === "SET") return json({}, false);
    if (body[0] === "SET") db[body[1]] = body[2];
    if (body[0] === "DEL") delete db[body[1]];
    return json({ result: body[0] === "GET" ? db[body[1]] ?? null : 1 });
  }
  if (String(url).includes("graph.facebook.com")) {
    if (body.type === "interactive" && buttonsFail) return json({}, false);
    sent.push(body); return json({});
  }
  if (String(url).includes("openai.com")) { asked++; return json({ choices: [{ message: { content: "Answer" }, finish_reason: "stop" }] }); }
  throw new Error("unexpected " + url);
};
const start = (user) => { db = user ? { "wauser:27": JSON.stringify(user) } : {}; sent = []; asked = 0; kvDown = buttonsFail = false; };
const post = async (m) => {
  await handler({ method: "POST", headers: { host: "skolo.test" }, body: { entry: [{ changes: [{ value: { messages: [{ from: "27", id: "m" + ++n, ...m }] } }] }] } },
    { status() { return this; }, end() {} });
  const last = sent.at(-1);
  return last?.interactive?.body.text ?? last?.text?.body;
};
const say = (body) => post({ type: "text", text: { body } });
const tap = (id) => post({ type: "interactive", interactive: { type: "button_reply", button_reply: { id, title: "x" } } });
const user = () => JSON.parse(db["wauser:27"]);

test("consent: an adult is asked once, then helped", async () => {
  start();
  assert.match(await say("Solve x + 1 = 2"), /18 or older/);
  assert.equal(asked, 0); assert.equal(db["wa:27"], undefined);
  await tap("age_yes");
  assert.equal(user().consent.by, "adult"); assert.equal(asked, 0);
  assert.match(await say("Solve x + 1 = 2"), /Answer/);
  assert.equal(asked, 1); assert.equal(user().msgCount, 1); assert.equal(user().consent.by, "adult");
});

test("consent: under 18 needs a parent or guardian, by typing or tapping", async () => {
  start();
  await say("hi");
  assert.match(await say("No"), /parent or guardian/);
  assert.match(await say("yes"), /parent or guardian/); // a plain yes is not enough here
  assert.match(await say("just answer me"), /parent or guardian/);
  assert.equal(asked, 0); assert.ok(!user().consent);
  await say("I agree.");
  assert.equal(user().consent.by, "guardian"); assert.ok(user().consent.at);
  assert.match(await say("Solve x + 1 = 2"), /Answer/);
});

test("consent: a refusal means no answers, and photos are held back too", async () => {
  start();
  await say("hi"); await tap("age_no");
  assert.match(await tap("guardian_decline"), /can't help without/);
  assert.match(await post({ type: "image", image: { id: "p" } }), /18 or older/);
  assert.equal(asked, 0);
});

test("consent: WITHDRAW deletes the chat history and stops answers", async () => {
  start({ paidUntil: 9e9, msgCount: 5, refCode: "SK1234", consent: { by: "guardian", at: "x", v: 1 } });
  await say("Question"); assert.ok(db["wa:27"]);
  assert.match(await say("withdraw"), /withdrawn/);
  assert.equal(db["wa:27"], undefined); assert.equal(user().consent, null); assert.equal(user().paidUntil, 9e9);
  assert.match(await say("Question"), /18 or older/); assert.equal(asked, 1);
});

test("consent: existing paying users are asked and keep their subscription", async () => {
  start({ paidUntil: 9e9, msgCount: 5, refCode: "SK1234" });
  assert.match(await say("Question"), /18 or older/);
  await tap("age_yes");
  assert.equal(user().paidUntil, 9e9); assert.equal(user().msgCount, 5);
  assert.match(await say("Question"), /Answer/);
});

test("consent: never assumed if it can't be saved; buttons fall back to text", async () => {
  start({ msgCount: 0, refCode: "SK1234", consentStep: "age" });
  kvDown = true;
  assert.match(await tap("age_yes"), /couldn't save/);
  kvDown = false; buttonsFail = true;
  assert.match(await say("hello"), /reply \*YES\* or \*NO\*/); assert.equal(sent.at(-1).type, "text");
  assert.equal(asked, 0);
});

test("always-paid numbers: matched exactly, in local or international form", async () => {
  const { alwaysPaid } = await import("../api/_wauser.js");
  assert.ok(alwaysPaid("27821234567", "082 123 4567"));
  assert.ok(alwaysPaid("27821234567", "27110000000, +27 82 123 4567"));
  assert.ok(!alwaysPaid("27821234568", "0821234567"));
  assert.ok(!alwaysPaid("27821234567", "")); assert.ok(!alwaysPaid("27821234567", "4567, ,"));

  start({ msgCount: 9, refCode: "SK1234", consent: { by: "adult", at: "x", v: 1 } });
  assert.match(await say("Question"), /R50\/month/);
  process.env.SKOLO_ALWAYS_PAID = "27";
  try { assert.equal(await say("Question"), "Answer"); } finally { delete process.env.SKOLO_ALWAYS_PAID; }
});
