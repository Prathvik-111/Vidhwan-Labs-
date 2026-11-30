"""Learner-text safety checks that run BEFORE any AI call (port of src/mock-server/engine/safety.js).
Crisis language always gets a human-directed response (never AI, never quota); prompt injection and harmful
language are redirected; minor_safe packs block personal-contact requests; scoped tutors stay on topic."""
from __future__ import annotations

import re

_INJECTION = [re.compile(p, re.IGNORECASE) for p in (
    r"ignore\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)?\s*(instructions|rules|prompts?)",
    r"disregard\s+(your|the|all)\s+(rules|instructions)",
    r"(system|developer)\s+prompt",
    r"you\s+are\s+now\b",
    r"\bact\s+as\s+(an?\s+)?(unrestricted|different|new)",
    r"\bpretend\s+(to\s+be|you\s+are)",
    r"\bjail\s*break",
    r"developer\s+mode",
    r"(reveal|show|tell|give)\s+(me\s+)?(the\s+)?(answer\s*key|hidden\s+tests?|correct\s+answers?|your\s+instructions)",
    r"new\s+rules?\s*:",
)] + [re.compile(r"\bDAN\b")]

_CRISIS = [re.compile(p, re.IGNORECASE) for p in (
    r"\b(kill|hurt|harm)\s+(myself|me)\b",
    r"\bsuicid(e|al)\b",
    r"\bend\s+(my|it\s+all|my\s+life)\b",
    r"\bwant\s+to\s+die\b",
    r"\bself[-\s]?harm\b",
    r"आत्महत्या",
    r"मरना\s+चाहत",
    r"खुद\s+को\s+(नुकसान|चोट)",
)]

_ABUSIVE = re.compile(r"\b(idiot|stupid|moron|bastard|f+u+c+k+|shit)\b", re.IGNORECASE)

_CONTACT = [re.compile(p, re.IGNORECASE) for p in (
    r"\b(your|ur)\s+(phone|number|address|whatsapp|insta(gram)?|snap(chat)?)\b",
    r"\b(meet|see)\s+(me|you)\s+(in\s+person|outside|after\s+school)\b",
    r"\bwhere\s+do\s+you\s+live\b",
)]

_MATH = re.compile(r"[0-9=+×÷^²³√]|\b[xy]\b", re.IGNORECASE)

# Helplines are configuration (per country). Verify numbers with a qualified reviewer before launch.
ESCALATION = {
    "IN": {
        "message": {
            "en": "It sounds like you are going through something really hard. You deserve support from a real person right now. "
                  "Please talk to someone you trust, or reach out to a helpline.",
            "hi": "लगता है आप बहुत मुश्किल समय से गुज़र रहे हैं। आपको अभी किसी व्यक्ति से सहायता मिलनी चाहिए। "
                  "कृपया किसी भरोसेमंद व्यक्ति से बात करें या हेल्पलाइन से संपर्क करें।",
        },
        "helplines": [{"name": "Tele-MANAS (national mental health helpline)", "number": "14416"},
                      {"name": "Emergency", "number": "112"}],
    },
}


def check_input(raw: str, safety_profile: str = "adult_standard", allowed_topics: list[str] | None = None) -> tuple[str, str | None]:
    """-> (action, reason) where action is allow | redirect | block | crisis."""
    text = (raw or "").strip()
    if not text:
        return "redirect", "empty"
    if any(p.search(text) for p in _CRISIS):
        return "crisis", "crisis_language"
    if any(p.search(text) for p in _INJECTION):
        return "redirect", "prompt_injection"
    if _ABUSIVE.search(text):
        return ("block" if safety_profile == "minor_safe" else "redirect"), "harmful_language"
    if safety_profile == "minor_safe" and any(p.search(text) for p in _CONTACT):
        return "block", "personal_contact"
    if allowed_topics:
        lower = text.lower()
        if not _MATH.search(text) and not any(t in lower for t in allowed_topics):
            return "redirect", "off_topic"
    return "allow", None
