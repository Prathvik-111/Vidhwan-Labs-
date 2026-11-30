"""Deterministic, content-grounded answers used when the AI provider is not configured, fails, or returns output
that does not validate (port of the app's simulator, src/mock-server/gateway.js `simulate`). The learner always
gets a useful, honest response; nothing here invents facts beyond the pack's authored content."""
from __future__ import annotations

import re

_STOP = {"the", "a", "an", "of", "to", "and", "or", "is", "are", "in", "for", "on", "with", "as", "by", "be", "it", "that",
         "this", "at", "from"}


def words(text: str) -> list[str]:
    return [w for w in re.sub(r"[^a-z0-9\s]", " ", str(text).lower()).split() if w and w not in _STOP]


def coverage(answer: str, key_point: str) -> float:
    aw = set(words(answer))
    pw = [w for w in words(key_point) if len(w) > 3]
    if not pw:
        return 0.0
    hits = [w for w in pw if w in aw or any(len(a) > 4 and (a.startswith(w[:5]) or w.startswith(a[:5])) for a in aw)]
    return len(hits) / len(pw)


def error_explanation(passed: int, total: int, loops: int) -> dict:
    return {
        "explanation": "All hidden tests passed. Try to explain your approach out loud as you would in an interview."
        if passed == total else
        f"Your solution passed {passed} of {total} hidden tests. Re-check edge cases such as empty input, a single element, "
        "negative numbers and duplicates — without changing the parts that already work.",
        "complexity": "Nested loops suggest about O(n²) time. A hash map or a single pass may bring it to O(n)." if loops >= 2
        else "A single pass is about O(n) time." if loops == 1
        else "No loops detected; check the time complexity of any built-in calls you use.",
    }


def interview_turn(learner_text: str, key_points: list[str], follow_up_used: bool) -> dict:
    per = [coverage(learner_text, p) for p in key_points]
    covered = sum(1 for v in per if v >= 0.5)
    ratio = covered / len(key_points) if key_points else 0.0
    length = len(words(learner_text))
    sentences = len([s for s in re.split(r"[.!?]+", learner_text) if len(s.strip()) > 3])
    scores = {
        "correctness": min(5, round(ratio * 5 + (0.5 if length > 12 else 0))),
        "completeness": min(5, round(ratio * 5)),
        "clarity": max(1, min(5, 4 if sentences >= 2 else 3 if length > 8 else 2)),
        "depth": min(5, round(ratio * 3 + (2 if length > 40 else 1 if length > 20 else 0))),
    }
    missed = [p for p, v in zip(key_points, per) if v < 0.5]
    feedback = ("Clear and complete. You covered the key ideas." if not missed
                else f"Good start. To strengthen it, also mention: {'; '.join(missed[:2])}.")
    follow = f"Could you say a little more about {missed[0]}?" if (not follow_up_used and ratio < 0.5 and missed) else None
    return {"scores": scores, "feedback": feedback, "follow_up": follow, "uncertain": length < 4}


_RULES = [
    (re.compile(r"\bhow much price\b", re.IGNORECASE), "how much price", "How much is it?"),
    (re.compile(r"\bi am go\b", re.IGNORECASE), "I am go", "I am going"),
    (re.compile(r"\bmy name are\b", re.IGNORECASE), "my name are", "my name is"),
    (re.compile(r"\bi has\b", re.IGNORECASE), "I has", "I have"),
    (re.compile(r"\byesterday i go\b", re.IGNORECASE), "yesterday I go", "yesterday I went"),
]
_DONT = re.compile(r"\b(he|she|it) don't\b", re.IGNORECASE)
ROLEPLAY_LINES = {
    "ptm": ["Thank you for asking. Riya is doing well in reading. Would you like to know about her maths?",
            "She needs a little help with homework. Can you help her at home for 15 minutes?",
            "Thank you for coming today. Do you have any other questions?"],
    "doctor": ["I see. Since when do you have this problem?", "Do you also have a fever or a cough?",
               "Please take this medicine after food. Come back if you do not feel better in three days."],
    "shopping": ["This one is ₹800. It is very good quality.", "Okay, for you ₹700. Shall I pack it?", "Thank you! Please come again."],
    "directions": ["The station is near. Go straight and then turn left.", "It is a five minute walk. Do you need a ticket also?",
                   "The ticket counter is on the right side. Have a good day!"],
    "introduce": ["Nice to meet you! Where do you live?", "That is lovely. What do you like to do in your free time?",
                  "Thank you for sharing. Welcome to the group!"],
    "job": ["Thank you. What work have you done before?", "What are your strengths?", "Good. Why do you want this job?"],
}
_PRAISE = ["Well done — you are speaking clearly.", "Good try! Short sentences are perfect.", "Nice! You used useful words.",
           "Great effort. Keep going."]


def roleplay_turn(learner_text: str, scenario: dict, turn_no: int) -> dict:
    corrections = []
    m = _DONT.search(learner_text)
    if m:
        corrections.append({"original": m.group(0), "better": f"{m.group(1)} doesn't"})
    for pattern, original, better in _RULES:
        if len(corrections) >= 2:
            break
        if pattern.search(learner_text):
            corrections.append({"original": original, "better": better})
    lines = scenario.get("follow_ups") or ROLEPLAY_LINES.get(scenario["id"]) or ["Thank you. Please tell me more.", "I understand. What happened next?",
                                            "Thank you for practising with me!"]
    return {"reply": lines[min(turn_no - 1, len(lines) - 1)], "corrections": corrections[:2],
            "encouragement": _PRAISE[turn_no % len(_PRAISE)]}


def tutor_turn(learner_text: str, lessons: list[dict]) -> dict:
    lower = learner_text.lower()
    lesson = next((x for x in lessons if any(k in lower for k in x["keywords"])), lessons[0] if lessons else None)
    if lesson is None:
        return {"reply": "Let's take it step by step. What is the first thing the question asks you to find?", "in_scope": True}
    first = lesson["body"].split(". ")[0]
    return {"reply": f"Let's take it step by step. {first}. Try the first step yourself — what do you get?", "in_scope": True}


def speaking_feedback(transcript: str, key_words: list[str]) -> dict:
    lower = transcript.lower()
    found = [w for w in key_words if w.lower() in lower]
    ratio = len(found) / len(key_words) if key_words else 0.0
    return {"clarity": "clear" if ratio >= 0.8 else "mostly_clear" if ratio >= 0.4 else "try_again",
            "key_words_found": found,
            "tip": "Lovely. Try saying it a little faster next time." if ratio >= 0.8
            else f"Try to include: {', '.join(w for w in key_words if w not in found)}."}


def resume_analysis(text: str, job_description: str | None) -> dict:
    lower = text.lower()
    expected = ["python", "java", "sql", "git", "data structures", "dbms", "operating systems", "communication", "projects"]
    missing = [s for s in expected if s not in lower]
    lines = [ln.strip() for ln in re.split(r"\n|\.\s", text) if len(ln.strip()) > 20]
    verbs = re.compile(r"(built|developed|designed|led|improved|created|implemented)", re.IGNORECASE)
    weak = [f'Make this more specific with an action verb or a number: "{ln[:80]}"'
            for ln in lines if not re.search(r"\d", ln) and not verbs.search(ln)][:3]
    formatting = []
    if len(text) < 400:
        formatting.append("The resume text looks short. Check that sections for education, projects and skills are all present.")
    if not re.search(r"education", text, re.IGNORECASE):
        formatting.append("Add a clear 'Education' heading.")
    if not re.search(r"project", text, re.IGNORECASE):
        formatting.append("Add a 'Projects' section with 2–3 projects.")
    jd = list(dict.fromkeys(w for w in words(job_description or "") if len(w) > 3))
    return {"missing_skills": missing[:5], "weak_descriptions": weak, "formatting": formatting,
            "keyword_gaps": [w for w in jd if w not in lower][:8]}
