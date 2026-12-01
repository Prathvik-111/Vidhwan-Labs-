# Engine gap report — zero-code-change test (spec §1.5, week 10)

Placement was built first. School and Adult English were then added as pack files. Every engine change they needed is listed here, as the spec requires.

| Needed by | Engine change | Size | Generic? |
|---|---|---|---|
| Adult English | `scoring.method: level_progress` (levels A1→B1 from topic `level` + `level_pass_mastery`) alongside `readiness` | ~40 lines in `engine/mastery.js` | Yes — any levelled curriculum |
| School | `scoring.method: mastery_overview` (no single high-stakes score for minors) | ~10 lines | Yes |
| Adult English | `plan_templates.mix` (alternate activity types) and `warmup_activity` | ~25 lines in `engine/plan.js` | Yes |
| Adult English | `speaking` and `reflection` activity plug-ins | one plug-in each in `handlers/activities.js`; plan/mastery/reporting unchanged | Yes |
| School | Subject-restricted tutor: `allowed_topics` on the tutor scenario, checked by the gateway safety pre-check | content field + 6 lines in `engine/safety.js` | Yes |
| Both | Topic `level` field in taxonomy; `levels[]` descriptions | schema addition | Yes |

No pack-specific branches exist in engine code: no engine function checks a pack id. (The default packs for a new personal workspace are tenant configuration in the signup handler, not engine logic.)

**Registry follow-up (cross-contract alignment):** the database branch's `ActivityType` enum lists `quiz | code | conversation | lesson | reflection`. This build also uses `speaking` and `file_review` (P1). Per the integration gate, the database, backend and frontend owners need to update `canonical_registry.ts` together before release.
