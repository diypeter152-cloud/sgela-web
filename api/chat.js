// ============================================================
//  SGELA AI — backend (Vercel serverless, streaming)
//  Sends the answer back as plain text (one piece, see below).
//  Your OpenAI key never leaves the server.
// ============================================================

import fs from "fs";
import path from "path";
import { verifyCode } from "./_auth.js";
import { askSkolo } from "./_ai.js";

export const maxDuration = 60;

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

  try {
    const { messages } = req.body || {};
    if (!Array.isArray(messages)) {
      return res.status(400).json({ error: "messages must be an array" });
    }
    // Only plain user/assistant text from the browser; never let the
    // client send system or tool messages into the model.
    const recent = messages
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .slice(-10);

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
