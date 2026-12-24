// Run with: npm test
// A payment only counts when it is signed AND PayFast itself answers VALID.
import test from "node:test";
import assert from "node:assert/strict";

process.env.UPSTASH_REDIS_REST_URL = "https://kv.test";
process.env.UPSTASH_REDIS_REST_TOKEN = "x";
process.env.PAYFAST_MODE = "live";
process.env.PAYFAST_MERCHANT_ID = "1";
process.env.PAYFAST_MERCHANT_KEY = "k";
process.env.PAYFAST_PASSPHRASE = "test";
import crypto from "node:crypto";
const { pfSignature } = await import("../api/_payfast.js");
const { default: notify } = await import("../api/pay-notify.js");

async function pay(reply, { ok = true, tamper, body: given } = {}) {
  const db = { "pay:p1": "pending" };
  globalThis.fetch = async (url, o = {}) => {
    if (String(url).startsWith("https://kv.test")) {
      const b = JSON.parse(o.body);
      if (b[0] === "SET") db[b[1]] = b[2];
      return { ok: true, json: async () => ({ result: b[0] === "GET" ? db[b[1]] ?? null : 1 }) };
    }
    return { ok, text: async () => reply };
  };
  const fields = [["m_payment_id", "p1"], ["payment_status", "COMPLETE"], ["amount_gross", "50.00"]];
  const body = given || { ...Object.fromEntries(fields), signature: pfSignature(fields) };
  if (tamper) Object.assign(body, tamper);
  await notify({ method: "POST", headers: { host: "skolo.test" }, body }, { status() { return this; }, end() {} });
  return db["pay:p1"];
}

test("PayFast: VALID unlocks, with or without a line break after it", async () => {
  assert.equal(await pay("VALID"), "paid");
  assert.equal(await pay("VALID\r\n"), "paid");
});

test("PayFast: a real-style notification with blank fields unlocks", async () => {
  const f = { m_payment_id: "p1", pf_payment_id: "1089250", payment_status: "COMPLETE", item_name: "Skolo Monthly Subscription", item_description: "",
    amount_gross: "50.00", custom_str1: "", custom_str2: "", name_first: "Thabo", name_last: "", email_address: "t@example.com" };
  const str = new URLSearchParams(f).toString() + "&passphrase=test"; // built separately from our own signing code
  const signature = crypto.createHash("md5").update(str).digest("hex");
  assert.equal(await pay("VALID", { body: { ...f, signature } }), "paid");
  assert.equal(await pay("VALID", { body: { ...f, name_last: "X", signature } }), "pending");
  assert.equal(await pay("VALID", { body: f }), "pending");
});

test("PayFast: INVALID, errors and altered payments never unlock", async () => {
  assert.equal(await pay("INVALID"), "pending");
  assert.equal(await pay(""), "pending");
  assert.equal(await pay("VALID", { ok: false }), "pending");
  assert.equal(await pay("VALID", { tamper: { m_payment_id: "p1", amount_gross: "5.00" } }), "pending");
  assert.equal(await pay("VALID", { tamper: { signature: "0".repeat(32) } }), "pending");
});
