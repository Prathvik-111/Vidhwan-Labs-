// Pack registry for the mock API. In production these files are loaded, validated and
// versioned by the backend; the browser only ever receives the projection.
import placementManifest from "../../packs/placement/manifest.json";
import placementContent from "../../packs/placement/content.json";
import placementPrompts from "../../packs/placement/prompts.json";
import schoolManifest from "../../packs/school/manifest.json";
import schoolContent from "../../packs/school/content.json";
import schoolPrompts from "../../packs/school/prompts.json";
import englishManifest from "../../packs/adult_english/manifest.json";
import englishContent from "../../packs/adult_english/content.json";
import englishPrompts from "../../packs/adult_english/prompts.json";
import { validateManifest } from "./engine/manifest.js";

const RAW = {
  placement: { manifest: placementManifest, content: placementContent, prompts: placementPrompts },
  school: { manifest: schoolManifest, content: schoolContent, prompts: schoolPrompts },
  adult_english: { manifest: englishManifest, content: englishContent, prompts: englishPrompts },
};

export const PACKS = {};
export const PACK_LOAD_ERRORS = {};

for (const [packId, pack] of Object.entries(RAW)) {
  const result = validateManifest(pack.manifest, { content: pack.content });
  if (result.valid) PACKS[packId] = pack;
  else PACK_LOAD_ERRORS[packId] = result.errors; // fail closed: invalid packs are never served
}

export function getPack(packId) {
  return PACKS[packId] ?? null;
}

export function contentIndex(pack) {
  const available = new Set();
  for (const question of pack.content.questions ?? []) available.add(`quiz:${question.node}`);
  for (const lesson of pack.content.lessons ?? []) available.add(`lesson:${lesson.node}`);
  for (const problem of pack.content.coding_problems ?? []) available.add(`code:${problem.node}`);
  for (const set of pack.content.interview_sets ?? []) available.add(`conversation:${set.node}`);
  for (const scenario of pack.content.roleplay_scenarios ?? []) available.add(`conversation:${scenario.node}`);
  for (const prompt of pack.content.speaking_prompts ?? []) available.add(`speaking:${prompt.node}`);
  return available;
}

export function questionById(pack, id) {
  return pack.content.questions.find((question) => question.id === id) ?? null;
}

/** Learner projection of a question: never includes the answer key or explanation. */
export function projectQuestion(question) {
  return { itemId: question.id, node: question.node, difficulty: question.difficulty, stem: question.stem, stemHint: question.stem_hint ?? null, options: question.options.map(({ id, text }) => ({ id, text })), audioRef: question.audio_ref ?? null };
}
