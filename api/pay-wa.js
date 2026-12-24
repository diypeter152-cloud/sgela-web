// Pay-by-link for WhatsApp. A student taps this link from the chat; we
// build a signed PayFast request tying the payment to their phone number
// (custom_str1) and auto-submit them to PayFast's secure page.
import crypto from "crypto";
import { PF, pfConfigured, pfProcessUrl, pfSignature } from "./_payfast.js";
import { kvConfigured, kvSet, kvIncr } from "./_kv.js";

const PRICE = "50.00";
const ITEM = "Skolo Monthly Subscription";

export default async function handler(req, res) {
  const number = (req.query && req.query.n) ? String(req.query.n).replace(/[^0-9]/g, "") : "";
  if (!number) { res.status(400).send("Missing number"); return; }
  if (!pfConfigured() || !kvConfigured()) {
    res.status(200).send(htmlMessage("Payments aren't switched on yet. Please try again soon."));
    return;
  }

  const origin = `https://${req.headers.host}`;
  const mPaymentId = "wa_" + crypto.randomBytes(8).toString("hex");
  try { await kvSet(`pay:${mPaymentId}`, "pending", 7200); } catch {}
  try { await kvIncr("stat:taps"); } catch {} // funnel: pay links tapped

  const fields = [
    ["merchant_id", PF.merchantId],
    ["merchant_key", PF.merchantKey],
    ["return_url", `${origin}/thanks.html`],
    ["cancel_url", `${origin}/thanks.html?c=1`],
    ["notify_url", `${origin}/api/pay-notify`],
    ["m_payment_id", mPaymentId],
    ["amount", PRICE],
    ["item_name", ITEM],
    ["custom_str1", number], // <- the WhatsApp number to unlock
  ];
  if (PF.passphrase) fields.push(["signature", pfSignature(fields)]);

  const inputs = fields.map(([n, v]) => `<input type="hidden" name="${n}" value="${String(v).replace(/"/g, "&quot;")}">`).join("");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.status(200).send(
    page("Taking you to PayFast…", `<div class="mid">
<p class="chalk">R50.00</p>
<h1>Taking you to secure payment…</h1>
<p class="sub">You'll pay on PayFast by card or instant EFT, then come straight back.</p>
</div>
<form id="f" action="${pfProcessUrl()}" method="post">${inputs}
<p>Nothing happening?</p>
<button type="submit">Continue to PayFast</button></form>
<script>document.getElementById('f').submit();</script>`)
  );
}

function htmlMessage(msg) {
  return page("Skolo payments", `<div class="mid"><h1>${msg}</h1></div>
<a class="btn" href="https://wa.me/27625380706">Back to WhatsApp</a>`);
}

// Skolo look (see public/site.css). Styles are inline and the fonts load without
// blocking, so nothing slows down the hand-over to PayFast.
function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<meta name="theme-color" content="#0E3B2E"><link rel="icon" href="/logo.svg" type="image/svg+xml">
<link rel="stylesheet" media="print" onload="this.media='all'" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@700;800&family=Caveat:wght@700&family=Plus+Jakarta+Sans:wght@500;800&display=swap">
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;max-width:560px;margin-inline:auto;padding:28px 24px 40px;background:#0E3B2E;color:#fff;font:500 17px/26px 'Plus Jakarta Sans',system-ui,sans-serif}
html{background:#0E3B2E}
.brand{display:flex;align-items:center;gap:10px;font:700 22px/1 'Bricolage Grotesque',system-ui,sans-serif}
.mid{flex:1;display:flex;flex-direction:column;justify-content:center;padding:32px 0}
.chalk{margin:0;font:700 72px/76px Caveat,'Segoe Print',cursive;color:#FFC93C}
h1{margin:16px 0 0;font:800 36px/41px 'Bricolage Grotesque',system-ui,sans-serif;letter-spacing:-.02em}
.sub{margin:14px 0 0;color:#D5E5DC}
form p{margin:0 0 12px;font-size:15px;line-height:22px;color:#D5E5DC}
button,.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:56px;border:0;border-radius:14px;background:#FFC93C;color:#0B2A20;font:800 18px 'Plus Jakarta Sans',system-ui,sans-serif;text-decoration:none;cursor:pointer}
.btn{background:#25D366}
:focus-visible{outline:3px solid #fff;outline-offset:3px}
</style></head><body>
<div class="brand"><img src="/logo.svg" alt="" width="36" height="36">Skolo</div>
${body}
</body></html>`;
}
