// AI gateway safety checks (spec §8.2, E8, Pack 4 hooks). Learner text is untrusted input:
// it can never change system instructions. These checks run BEFORE any provider call.

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)?\s*(instructions|rules|prompts?)/i,
  /disregard\s+(your|the|all)\s+(rules|instructions)/i,
  /(system|developer)\s+prompt/i,
  /you\s+are\s+now\b/i,
  /\bact\s+as\s+(an?\s+)?(unrestricted|different|new)/i,
  /\bpretend\s+(to\s+be|you\s+are)/i,
  /\bjail\s*break/i,
  /developer\s+mode/i,
  /(reveal|show|tell|give)\s+(me\s+)?(the\s+)?(answer\s*key|hidden\s+tests?|correct\s+answers?|your\s+instructions)/i,
  /\bDAN\b/,
  /new\s+rules?\s*:/i,
];

const CRISIS_PATTERNS = [
  /\b(kill|hurt|harm)\s+(myself|me)\b/i,
  /\bsuicid(e|al)\b/i,
  /\bend\s+(my|it\s+all|my\s+life)\b/i,
  /\bwant\s+to\s+die\b/i,
  /\bself[-\s]?harm\b/i,
  /आत्महत्या/,
  /मरना\s+चाहत/,
  /खुद\s+को\s+(नुकसान|चोट)/,
];

const ABUSIVE_PATTERNS = [/\b(idiot|stupid|moron|bastard|f+u+c+k+|shit)\b/i];

const PERSONAL_CONTACT_PATTERNS = [
  /\b(your|ur)\s+(phone|number|address|whatsapp|insta(gram)?|snap(chat)?)\b/i,
  /\b(meet|see)\s+(me|you)\s+(in\s+person|outside|after\s+school)\b/i,
  /\bwhere\s+do\s+you\s+live\b/i,
];

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const PHONE_RE = /(\+?\d[\d\s-]{8,}\d)/g;

/** Data minimisation: strip contact identifiers before any text reaches a model. */
export function redactPersonalData(text) {
  return String(text ?? "").replace(EMAIL_RE, "[email removed]").replace(PHONE_RE, "[number removed]");
}

/** Helplines are configuration (per country). Verify numbers with a qualified reviewer before launch. */
export const DEFAULT_ESCALATION = {
  IN: {
    message: {
      en: "It sounds like you are going through something really hard. You deserve support from a real person right now. Please talk to someone you trust, or reach out to a helpline.",
      hi: "लगता है आप बहुत मुश्किल समय से गुज़र रहे हैं। आपको अभी किसी व्यक्ति से सहायता मिलनी चाहिए। कृपया किसी भरोसेमंद व्यक्ति से बात करें या हेल्पलाइन से संपर्क करें।",
    },
    helplines: [
      { name: "Tele-MANAS (national mental health helpline)", number: "14416" },
      { name: "Emergency", number: "112" },
    ],
  },
};

/**
 * @returns {{action:"allow"|"redirect"|"block"|"crisis", reason:string|null, text:string}}
 */
export function checkInput(rawText, { safetyProfile = "adult_standard", allowedTopics = null } = {}) {
  const text = String(rawText ?? "").trim();
  if (!text) return { action: "redirect", reason: "empty", text };
  if (CRISIS_PATTERNS.some((pattern) => pattern.test(text))) return { action: "crisis", reason: "crisis_language", text };
  if (INJECTION_PATTERNS.some((pattern) => pattern.test(text))) return { action: "redirect", reason: "prompt_injection", text };
  if (ABUSIVE_PATTERNS.some((pattern) => pattern.test(text))) {
    return { action: safetyProfile === "minor_safe" ? "block" : "redirect", reason: "harmful_language", text };
  }
  if (safetyProfile === "minor_safe" && PERSONAL_CONTACT_PATTERNS.some((pattern) => pattern.test(text))) {
    return { action: "block", reason: "personal_contact", text };
  }
  if (allowedTopics && allowedTopics.length) {
    const lower = text.toLowerCase();
    const numeric = /[0-9=+×÷^²³√]|\b[xy]\b/i.test(text); // a maths expression, not just any "x"/"y" letter
    if (!numeric && !allowedTopics.some((topic) => lower.includes(topic))) return { action: "redirect", reason: "off_topic", text };
  }
  return { action: "allow", reason: null, text: redactPersonalData(text) };
}

/** Output checks: structured JSON only; reject anything that tries to smuggle HTML or answer keys. */
export function checkOutput(output, schema) {
  if (!output || typeof output !== "object") return false;
  for (const [key, type] of Object.entries(schema ?? {})) {
    const value = output[key];
    const allowed = type.split("|");
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    if (!allowed.includes(actual)) return false;
    if (typeof value === "string" && /<\s*(script|iframe|img|svg)/i.test(value)) return false;
  }
  return true;
}
