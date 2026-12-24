// ============================================================
//  Skolo — age and parent/guardian consent (POPIA)
//  Nothing a learner sends is answered, stored in chat memory or
//  passed to OpenAI until this says so. Saved on the user record:
//    consentStep: "age" | "guardian"        (question we last asked)
//    consent: { by: "adult" | "guardian", at: ISO date, v: version }
//  Raise CONSENT_VERSION if the wording changes enough to ask again.
// ============================================================

export const CONSENT_VERSION = 1;

const YES = ["YES", "Y", "YEBO", "JA", "18", "18+", "OVER 18"];
const NO = ["NO", "N", "NEE", "CHA", "UNDER 18"];
const AGREE = ["I AGREE", "AGREE", "AGREED"];
const DECLINE = ["NO", "N", "I DON'T AGREE", "I DO NOT AGREE", "DISAGREE", "DECLINE"];
const WITHDRAW = ["WITHDRAW", "WITHDRAW CONSENT"];

const ageButtons = [{ id: "age_yes", title: "Yes, 18 or older" }, { id: "age_no", title: "No, under 18" }];
const guardianButtons = [{ id: "guardian_agree", title: "I agree" }, { id: "guardian_decline", title: "I don't agree" }];

export function hasConsent(user) {
  return !!(user.consent && user.consent.v === CONSENT_VERSION);
}

// Works out what to do with a message. Returns null when the learner may carry on,
// otherwise { text, buttons?, patch?, forget? }: what to reply and what to save.
export function consentGate(user, message, origin, at = new Date().toISOString()) {
  const tapped = message.interactive?.button_reply?.id || "";
  const typed = (message.type === "text" ? message.text?.body || "" : "")
    .trim().toUpperCase().replace(/[’‘]/g, "'").replace(/[.!]+$/, "");
  const privacy = `${origin}/privacy.html`;

  if (hasConsent(user)) {
    if (WITHDRAW.includes(typed)) {
      return {
        text: "Done. Your consent is withdrawn and your chat history with me is deleted. If you want to use Skolo again, just send a message.",
        patch: { consent: null, consentStep: null },
        forget: true,
      };
    }
    if (tapped) return { text: "You're all set. Send me a question or a photo of it 📚" }; // an old button
    return null;
  }

  const step = user.consentStep || "";

  if (step === "guardian") {
    if (tapped === "guardian_agree" || AGREE.includes(typed)) {
      return {
        text: "Thank you. Your permission is saved.\n\nYou can take it back at any time by sending *WITHDRAW*.\n\nLearner, you're ready: send me your question or a photo of it 📚",
        patch: { consent: { by: "guardian", at, v: CONSENT_VERSION }, consentStep: null },
      };
    }
    if (tapped === "guardian_decline" || DECLINE.includes(typed)) {
      return {
        text: "No problem. I can't help without a parent or guardian's permission. If that changes, send me a message.",
        patch: { consentStep: null },
      };
    }
    return askGuardian(privacy);
  }

  if (step === "age") {
    if (tapped === "age_yes" || YES.includes(typed)) {
      return {
        text: `Thanks! You're ready: send me your question or a photo of it 📚\n\n_By carrying on you agree to our Privacy Policy: ${privacy}_`,
        patch: { consent: { by: "adult", at, v: CONSENT_VERSION }, consentStep: null },
      };
    }
    if (tapped === "age_no" || NO.includes(typed)) return askGuardian(privacy);
  }

  return {
    text: "Hi, I'm *Skolo*, your AI study tutor 👋\n\nOne quick thing before we start: are you *18 or older*?\n\nTap a button, or reply *YES* or *NO*.",
    buttons: ageButtons,
    patch: { consentStep: "age" },
  };
}

function askGuardian(privacy) {
  return {
    text: `Because you're under 18, I need a *parent or guardian* to say yes first. Please hand them the phone.\n\n*Parent or guardian:* Skolo is an AI tutor for schoolwork. To answer questions we use this WhatsApp number and the messages and photos sent here. They're processed by OpenAI and our other service providers, including outside South Africa. We never sell them.\n\nPrivacy Policy: ${privacy}\n\nIf you are this learner's parent or guardian and you give permission, tap *I agree* or reply *AGREE*.`,
    buttons: guardianButtons,
    patch: { consentStep: "guardian" },
  };
}
