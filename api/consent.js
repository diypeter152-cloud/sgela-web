// Web app: records the age / parent-or-guardian consent and returns a signed
// token. /api/chat refuses to answer without one (see _auth.js).
//   POST { by: "adult" | "guardian" } -> { token }
//   POST { withdraw: "<token>" }      -> { ok: true }
import { makeConsent, readConsent } from "./_auth.js";
import { kvConfigured, kvSet } from "./_kv.js";

const KEEP = 400 * 86400; // same as the WhatsApp record

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  if (!kvConfigured()) return res.status(503).json({ error: "not_configured" });
  const { by, withdraw } = req.body || {};
  try {
    if (withdraw) {
      const c = readConsent(withdraw);
      if (c) await kvSet(`webconsent:${c.id}`, JSON.stringify({ ...c, withdrawn: new Date().toISOString() }), KEEP);
      return res.status(200).json({ ok: true });
    }
    if (by !== "adult" && by !== "guardian") return res.status(400).json({ error: "bad_request" });
    const token = makeConsent(by);
    const c = readConsent(token);
    await kvSet(`webconsent:${c.id}`, JSON.stringify(c), KEEP); // no record, no consent
    return res.status(200).json({ token });
  } catch (e) {
    console.error("consent error", e);
    return res.status(500).json({ error: "server" });
  }
}
