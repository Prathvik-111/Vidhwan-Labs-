# Pack authoring guide

A pack turns the engine into a product for one audience. It is three files in `packs/<pack_id>/`:

| File | Contains | Ever sent to the browser? |
|---|---|---|
| `manifest.json` | Configuration (schema below) | Only the **projection** (`projectManifest`) — no prompts, limits or budgets |
| `content.json` | Questions with verified answers, lessons, coding problems, interview sets, role-play scenarios, speaking prompts | Only learner projections — never answer keys, solutions, judge signals or review notes |
| `prompts.json` | Versioned AI prompts per feature, output schema, model tier, output token cap, refusal text | Never |

Validate with the admin console (**Learning packs → Validate a pack manifest**) or in tests (`validateManifest(manifest, { content })`). Invalid packs fail closed: they are not served.

## Manifest schema (v1.0)

| Field | Rules |
|---|---|
| `schema_version` | `"1.0"` |
| `pack_id` | lowercase snake_case, immutable |
| `version` | semver; published versions are immutable — publish a new version for changes |
| `status` | `draft` → `validated` → `published` → `retired` |
| `display_name`, `description` | translation object for every language in `languages` |
| `safety_profile` | `adult_standard` · `minor_safe` · `sensitive` (minor_safe ⇒ guardian consent required, no leaderboards, no open chat) |
| `languages`, `default_language` | must include `en` (final fallback) |
| `goal_types[]` | `{ id, label{} }` |
| `taxonomy[]` | `{ code, parent_code, type: domain|topic, level?, translations{} }` — codes stable after publish |
| `activities[]` | `{ type: quiz|code|conversation|lesson|reflection|speaking|file_review, minutes, settings, ai_usage, safety }` — unknown types fail validation |
| `assessment` | `template_id, timed, duration_minutes, items_per_topic, topic_codes[], retake{min_days_between,max_attempts}, start_rule` |
| `scoring` | `method: readiness|mastery_overview|level_progress`, `formula_version`, `min_attempts_medium/high`, `recency_half_life_days`, `difficulty_weights`, `weak/strong_threshold`, `readiness_weights` (sum = 1) or `level_order` + `level_pass_mastery` |
| `plan_templates` | `allowed_daily_minutes[]` (5–240), `default_daily_minutes`, `templates[] {id, minutes, max_items}`, `activity_for_domain{}`, optional `warmup_activity`, `mix[]` |
| `ai_limits_per_day` | per-feature integers (e.g. `code_hints`, `conversation_sessions`, `conversation_turns`, `quiz_explanations`, `speaking_seconds`) |
| `labels` | per-language `score_name`, `coach_name`, `learner_name`, `conversation_name` |
| `consent_requirements` | `version`, `requires_guardian`, `age_band_required`, `allowed_age_bands[]`, `minor_age_bands[]` |
| `profile_fields[]` | `{ key, type: text|select|number, required, label{}, options[] }` — rendered by `ManifestRenderer`, unknown types fail closed |
| `feature_flags` | `open_chat`, `leaderboards`, `code_sandbox`, `voice_input`, `streaks: off|gentle|optional`, `shared_device_pin` |
| `report_templates` | learner summary sections; coach columns + `support_rule` |

## Appendix F checklist

- [ ] Audience, goal and safety profile defined; consent requirements listed.
- [ ] Taxonomy defined with translations; each node has enough questions or lessons (assessment topics must have questions — the validator checks).
- [ ] All objective questions have verified answers reviewed by a subject expert (`content.review.status`).
- [ ] Scoring method and weights documented and shown to learners (the Progress screen renders the formula).
- [ ] Plan templates match learners' real available time.
- [ ] Prompts written, reviewed and tested; safety scope and tone specified; refusal text per language.
- [ ] AI limits and usage budget set; measured in a trial (Admin → AI usage).
- [ ] Languages added; native-speaker review completed.
- [ ] Evaluation cases added to the AI test set.
- [ ] Pack validated by the loader; engine changes needed are listed in `docs/ENGINE_GAP_REPORT.md`.
