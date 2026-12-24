// ============================================================
//  SGELA AI — backend (Vercel serverless, streaming)
//  Sends the answer back as plain text (one piece, see below).
//  Your OpenAI key never leaves the server.
// ============================================================

import fs from "fs";
import path from "path";
import { verifyCode, readConsent } from "./_auth.js";
import { askSkolo } from "./_ai.js";

export const maxDuration = 60;
const MAX_IMAGE = 3_500_000; // characters; Vercel rejects request bodies over 4.5 MB

const SYSTEM_PROMPT = fs.readFileSync(
  path.join(process.cwd(), "api", "system_prompt.txt"),
  "utf8"
);

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // --- Access gate: require a valid (trial or paid) code ---
  const code = req.headers["x-sgela-access"] || (req.body && req.body.access);
  const check = verifyCode(code);
  if (!check.ok) {
    res.setHeader("Content-Type", "application/json");
    return res.status(402).json({
      error: "access_required",
      reason: check.reason,
    });
  }

  // --- Consent gate: 18 or older, or a parent/guardian has agreed ---
  if (!readConsent(req.headers["x-skolo-consent"])) {
    return res.status(403).json({ error: "consent_required" });
  }

  try {
    const { messages, image } = req.body || {};
    if (!Array.isArray(messages)) {
      return res.status(400).json({ error: "messages must be an array" });
    }
    // Only plain user/assistant text from the browser; never let the
    // client send system or tool messages into the model.
    const recent = messages
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .slice(-10);

    // An optional photo belongs to the newest question. It is used once, not stored.
    if (image !== undefined) {
      const last = recent.at(-1);
      if (!last || last.role !== "user" || typeof image !== "string" || image.length > MAX_IMAGE || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image)) {
        return res.status(400).json({ error: "bad_image" });
      }
      const caption = last.content.replace(/^\[photo[^\]]*\]\s*/, "").trim();
      recent[recent.length - 1] = {
        role: "user",
        content: [
          { type: "text", text: caption || "Here's a photo of a question I'm stuck on. Please read it and help me solve it, step by step the CAPS way." },
          { type: "image_url", image_url: { url: image } },
        ],
      };
    }

    // Same brain and accuracy fixes as WhatsApp (calculator tool, stronger
    // model for calculations, low temperature). The calculator needs the
    // full answer before sending, so the reply arrives in one piece; the
    // app's stream reader handles that unchanged.
    let result;
    try {
      result = await askSkolo([{ role: "system", content: SYSTEM_PROMPT }, ...recent]);
    } catch (e) {
      console.error("OpenAI error:", e);
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res
        .status(502)
        .end("Eish, I hit a snag thinking that through. Try again in a sec 🙏");
    }

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.write(result.text);
    if (result.truncated) {
      res.write("\n\n(I ran out of space there. Say **continue** and I'll finish the working.)");
    }
    res.end();
  } catch (err) {
    console.error("Server error:", err);
    try {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.status(500).end("Something went wrong on my side. Give it another go 🙏");
    } catch {}
  }
}
