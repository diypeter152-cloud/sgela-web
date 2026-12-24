// Run with: npm test
// Web app: nothing is answered without access AND consent; photos; moving
// a WhatsApp subscription to the browser.
import test from "node:test";
import assert from "node:assert/strict";

process.env.UPSTASH_REDIS_REST_URL = "https://kv.test";
process.env.UPSTASH_REDIS_REST_TOKEN = "x";
process.env.WHATSAPP_PHONE_ID = "1";
process.env.OPENAI_API_KEY = "x";
const { makeCode, verifyCode, makeConsent, readConsent } = await import("../api/_auth.js");
const { default: chat } = await import("../api/chat.js");
const { default: consent } = await import("../api/consent.js");
const { default: whatsapp } = await import("../api/whatsapp.js");

let db = {}, asked = [], sent = [], kvDown = false;
const json = (b, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => b, text: async () => "" });
globalThis.fetch = async (url, o = {}) => {
  const body = JSON.parse(o.body);
  if (String(url).startsWith("https://kv.test")) {
    if (kvDown) return json({}, false);
    if (body[0] === "SET") db[body[1]] = body[2];
    return json({ result: body[0] === "GET" ? db[body[1]] ?? null : 1 });
  }
  if (String(url).includes("openai.com")) { asked.push(body); return json({ choices: [{ message: { content: "Answer" }, finish_reason: "stop" }] }); }
  sent.push(body); return json({});
};
async function call(handler, body, headers = {}) {
  const r = { code: 200, body: "", setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, write(s) { this.body += s; }, end(s) { if (s) this.body += s; } };
  await handler({ method: "POST", headers: { host: "skolo.test", ...headers }, body }, r);
  return r;
}
const access = makeCode({ days: 7, type: "trial" });
const ok = { "x-sgela-access": access, "x-skolo-consent": makeConsent("adult") };
const q = [{ role: "user", content: "Hi" }];
const JPG = "data:image/jpeg;base64,/9j/4AAQ";

test("web app: no answer without both access and consent", async () => {
  asked = [];
  assert.equal((await call(chat, { messages: q })).code, 402);
  assert.equal((await call(chat, { messages: q }, { "x-sgela-access": access })).code, 403);
  assert.equal((await call(chat, { messages: q }, { "x-sgela-access": access, "x-skolo-consent": access })).code, 403);
  const forged = makeConsent("guardian").replace(/.$/, (c) => (c === "a" ? "b" : "a"));
  assert.equal((await call(chat, { messages: q }, { "x-sgela-access": access, "x-skolo-consent": forged })).code, 403);
  assert.equal(asked.length, 0);
  assert.equal((await call(chat, { messages: q }, ok)).body, "Answer");
  assert.ok(!verifyCode(makeConsent("adult")).ok); // consent never counts as a subscription
});

test("web app: consent is recorded, can be withdrawn, and is never assumed", async () => {
  db = {};
  const { body } = await call(consent, { by: "guardian" });
  const c = readConsent(body.token);
  assert.equal(c.c, "guardian"); assert.ok(db[`webconsent:${c.id}`]);
  await call(consent, { withdraw: body.token });
  assert.ok(JSON.parse(db[`webconsent:${c.id}`]).withdrawn);
  assert.equal((await call(consent, { by: "me" })).code, 400);
  kvDown = true;
  const r = await call(consent, { by: "adult" });
  kvDown = false;
  assert.equal(r.code, 500); assert.ok(!r.body.token);
});

test("web app: a photo reaches the AI with the newest question; bad ones are refused", async () => {
  asked = [];
  await call(chat, { messages: [...q, { role: "assistant", content: "Hey" }, { role: "user", content: "[photo] Do 3.1 only" }], image: JPG }, ok);
  const parts = asked[0].messages.at(-1).content;
  assert.equal(parts[0].text, "Do 3.1 only"); assert.equal(parts[1].image_url.url, JPG);
  await call(chat, { messages: [{ role: "user", content: "[photo of a question]" }], image: JPG }, ok);
  assert.match(asked[1].messages.at(-1).content[0].text, /photo of a question I'm stuck on/);
  for (const image of ["https://evil.test/a.jpg", "data:text/html;base64,AAAA", 5, "data:image/jpeg;base64," + "A".repeat(3500001)])
    assert.equal((await call(chat, { messages: q, image }, ok)).code, 400);
  assert.equal(asked.length, 2);
});

test("WhatsApp: WEB gives subscribers an unlocked link that ends with their subscription", async () => {
  const paidUntil = Math.floor(Date.now() / 1000) + 10 * 86400;
  const ask = async (u) => {
    db = { "wauser:27": JSON.stringify({ refCode: "SK1234", consent: { by: "adult", at: "x", v: 1 }, ...u }) }; sent = [];
    await call(whatsapp, { entry: [{ changes: [{ value: { messages: [{ from: "27", id: "w" + Math.random(), type: "text", text: { body: "Web" } }] } }] }] });
    return sent.at(-1).text.body;
  };
  const code = (await ask({ paidUntil, msgCount: 9 })).match(/https:\/\/skolo\.test\/app\.html#code=(\S+)/)[1];
  const v = verifyCode(code);
  assert.ok(v.ok); assert.equal(v.type, "paid"); assert.ok(Math.abs(v.exp - paidUntil) <= 86400);
  assert.doesNotMatch(await ask({ msgCount: 0 }), /#code=/);
  assert.doesNotMatch(await ask({ msgCount: 9 }), /#code=/);
});
