// Activity plug-in framework (spec E7). Each plug-in implements the same lifecycle:
// start → present item(s) → evaluate response → record result → update mastery.
// Adding a type means adding a plug-in here; plan, mastery and reporting code do not change.
import { clock, getDb, persist } from "../db.js";
import { fail, findOwned, notFound, validation } from "../core.js";
import { projectQuestion, questionById } from "../packs.js";
import { callAi, simulate } from "../gateway.js";
import { createJob, cancelJob, projectJob } from "../sandbox.js";
import { packContext, projectPlanItem, recordResponses, speakingSecondsToday, tenantContext, todaysSessions, transitionPlanItem } from "./learner.js";
import { canTransition } from "../engine/stateMachines.js";
import { byteLength, POLICY_BOUNDS, uuid, validateFreeText } from "../../shared/validation.js";

const languageOf = (ctx, requested) => {
  const candidates = [requested, ctx.actor.user.preferredLanguage, ctx.manifest.default_language, "en"];
  return candidates.find((code) => code && ctx.manifest.languages.includes(code)) ?? "en";
};

function sessionFor(req, type) {
  const ctx = tenantContext(req);
  const session = findOwned(getDb().activitySessions, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
  if (session.type !== type) throw notFound();
  return { session, ctx: packContext(req, session.packId) };
}

function completePlanItem(ctx, session, status = "completed") {
  if (!session.planItemId) return null;
  const item = getDb().planItems.find((row) => row.id === session.planItemId);
  if (!item || !canTransition("planItem", item.status, status)) return item ? projectPlanItem(item) : null;
  return projectPlanItem(transitionPlanItem(ctx, item, status));
}

// ------------------------------------------------------------------ plug-ins
const plugins = {
  quiz: {
    start(ctx, body) {
      const node = body.nodeCode;
      const pool = ctx.pack.content.questions.filter((question) => !node || question.node === node || question.node.startsWith(`${node}.`));
      if (!pool.length) throw notFound();
      return { nodeCode: node ?? pool[0].node, itemIds: pool.slice(0, 5).map((question) => question.id), answered: {} };
    },
    present(session, ctx) {
      return { nodeCode: session.data.nodeCode, items: session.data.itemIds.map((id) => projectQuestion(questionById(ctx.pack, id))), answered: session.data.answered };
    },
  },
  lesson: {
    start(ctx, body) {
      const lessons = ctx.pack.content.lessons ?? [];
      const lesson = lessons.find((item) => item.id === body.lessonId) ?? lessons.find((item) => item.node === body.nodeCode) ?? lessons[0];
      if (!lesson) throw notFound();
      return { nodeCode: lesson.node, lessonId: lesson.id, checkAnswered: null };
    },
    present(session, ctx) {
      const lesson = ctx.pack.content.lessons.find((item) => item.id === session.data.lessonId);
      const check = lesson.check_question ? questionById(ctx.pack, lesson.check_question) : null;
      return { nodeCode: lesson.node, lesson: { id: lesson.id, title: lesson.title, body: lesson.body, minutes: lesson.minutes }, checkQuestion: check && projectQuestion(check), checkAnswered: session.data.checkAnswered };
    },
  },
  code: {
    start(ctx, body) {
      if (!ctx.manifest.feature_flags?.code_sandbox) throw fail(409, "PACK_DISABLED");
      const problems = ctx.pack.content.coding_problems ?? [];
      const problem = problems.find((item) => item.id === body.problemId) ?? problems.find((item) => item.node === body.nodeCode) ?? problems[0];
      if (!problem) throw notFound();
      return { nodeCode: problem.node, problemId: problem.id, hintsUsed: 0, solutionRevealed: false, submissions: 0 };
    },
    present(session, ctx) {
      const problem = ctx.pack.content.coding_problems.find((item) => item.id === session.data.problemId);
      const settings = ctx.manifest.activities.find((activity) => activity.type === "code").settings;
      return {
        nodeCode: problem.node,
        problem: { id: problem.id, title: problem.title, difficulty: problem.difficulty, statement: problem.statement, examples: problem.examples, constraints: problem.constraints, starter: problem.starter, functionName: problem.function_name, testCount: problem.hidden_test_count },
        languages: settings.languages, maxSourceBytes: settings.max_source_bytes, limits: { timeSeconds: 2, memoryLimitKb: 128000, network: false }, hintsUsed: session.data.hintsUsed, maxHintLevel: problem.hints.length,
        hints: problem.hints.slice(0, session.data.hintsUsed), solution: session.data.solutionRevealed ? problem.solution : null,
      };
    },
  },
  conversation: {
    start(ctx, body) {
      const settings = ctx.manifest.activities.find((activity) => activity.type === "conversation").settings;
      const limit = ctx.manifest.ai_limits_per_day.conversation_sessions;
      if (limit && todaysSessions(ctx, "conversation").length >= limit) {
        throw fail(429, "RATE_LIMITED", { details: { feature: "conversation_sessions", limit, remaining: 0 } });
      }
      if (settings.mode === "technical_interview") {
        const sets = ctx.pack.content.interview_sets;
        const set = sets.find((item) => item.id === body.scenarioId) ?? sets.find((item) => item.node === body.nodeCode) ?? sets[0];
        const count = Math.min(set.questions.length, Math.max(settings.questions_per_session.min, Math.min(settings.questions_per_session.max, body.questionCount ?? 5)));
        return { mode: "technical_interview", nodeCode: set.node, scenarioId: set.id, questionIds: set.questions.slice(0, count).map((question) => question.id), questionIndex: 0, followUpUsed: false, maxTurns: count * 2, status: "open", difficulty: body.difficulty ?? 1 };
      }
      if (settings.mode === "role_play") {
        const scenario = ctx.pack.content.roleplay_scenarios.find((item) => item.id === body.scenarioId) ?? ctx.pack.content.roleplay_scenarios.find((item) => item.node === body.nodeCode) ?? ctx.pack.content.roleplay_scenarios[0];
        return { mode: "role_play", nodeCode: scenario.node, scenarioId: scenario.id, maxTurns: settings.max_turns, status: "open" };
      }
      const scenario = ctx.pack.content.tutor_scenarios[0];
      return { mode: "subject_tutor", nodeCode: scenario.node, scenarioId: scenario.id, maxTurns: settings.max_turns, status: "open" };
    },
    present(session, ctx) {
      const turns = getDb().conversationTurns.filter((turn) => turn.sessionId === session.id).sort((a, b) => a.turnNo - b.turnNo);
      const data = session.data;
      let scenario;
      let opening;
      if (data.mode === "technical_interview") {
        const set = ctx.pack.content.interview_sets.find((item) => item.id === data.scenarioId);
        scenario = { id: set.id, title: set.title, questionsTotal: data.questionIds.length };
        opening = set.questions.find((question) => question.id === data.questionIds[0]).text;
      } else if (data.mode === "role_play") {
        const item = ctx.pack.content.roleplay_scenarios.find((entry) => entry.id === data.scenarioId);
        scenario = { id: item.id, title: item.title, level: item.level };
        opening = item.opening;
      } else {
        const item = ctx.pack.content.tutor_scenarios.find((entry) => entry.id === data.scenarioId);
        scenario = { id: item.id, title: item.title };
        opening = ctx.manifest.default_language === "hi" ? "नमस्ते!" : "Hi! What would you like to revise in this week's maths topics?";
      }
      const used = turns.filter((turn) => turn.countsAsTurn).length;
      return { mode: data.mode, nodeCode: data.nodeCode, scenario, opening, status: data.status, maxTurns: data.maxTurns, remainingTurns: Math.max(0, data.maxTurns - used), questionIndex: data.questionIndex ?? null, turns: turns.map(projectTurn), report: data.report ?? null };
    },
  },
  speaking: {
    start(ctx, body) {
      if (!ctx.manifest.feature_flags?.voice_input) throw fail(409, "PACK_DISABLED");
      const prompts = ctx.pack.content.speaking_prompts;
      const prompt = prompts.find((item) => item.id === body.promptId) ?? prompts.find((item) => item.node === body.nodeCode) ?? prompts[0];
      return { nodeCode: prompt.node, promptId: prompt.id, attempts: [] };
    },
    present(session, ctx) {
      const prompt = ctx.pack.content.speaking_prompts.find((item) => item.id === session.data.promptId);
      const settings = ctx.manifest.activities.find((activity) => activity.type === "speaking").settings;
      const dailyLimit = ctx.manifest.ai_limits_per_day.speaking_seconds;
      const remaining = Math.max(0, dailyLimit - speakingSecondsToday(ctx));
      return { nodeCode: prompt.node, prompt: { id: prompt.id, text: prompt.text, keyWords: prompt.key_words }, maxSecondsPerAttempt: Math.min(settings.max_seconds_per_attempt, remaining), remainingSecondsToday: remaining, dailySeconds: dailyLimit, uploadsAudio: false, attempts: session.data.attempts };
    },
  },
  reflection: {
    start() { return { nodeCode: null, answers: null }; },
    present(session) { return { prompts: ["confidence_1_5", "what_went_well"], answers: session.data.answers }; },
  },
};

function projectTurn(turn) {
  return { turnNo: turn.turnNo, clientTurnId: turn.clientTurnId, learnerText: turn.learnerText, reply: turn.reply, kind: turn.kind, createdAt: turn.createdAt };
}

function projectSession(session, ctx) {
  return { id: session.id, type: session.type, packId: session.packId, status: session.status, planItemId: session.planItemId ?? null, createdAt: session.createdAt, ...plugins[session.type].present(session, ctx) };
}

// ------------------------------------------------------------------ routes
export const activityRoutes = {
  "POST /activities/:type/start": (req) => {
    const plugin = plugins[req.params.type];
    if (!plugin) throw notFound();
    const ctx = packContext(req, req.body?.packId);
    const activity = ctx.manifest.activities.find((item) => item.type === req.params.type && item.enabled !== false);
    if (!activity) throw fail(409, "PACK_DISABLED", { details: { activity: req.params.type } });
    const db = getDb();
    if (req.params.type === "speaking") {
      const voiceConsent = db.consents.find((item) => item.userId === ctx.actor.user.id && item.tenantId === ctx.tenant.id && item.packId === ctx.manifest.pack_id && item.type === "voice" && item.status === "granted");
      if (!voiceConsent && req.body?.inputMode !== "text") throw fail(409, "CONSENT_REQUIRED", { details: { type: "voice", version: ctx.manifest.consent_requirements.version } });
    }
    let planItem = null;
    if (req.body?.planItemId) {
      planItem = findOwned(db.planItems, req.body.planItemId, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
      if (planItem.status === "scheduled") transitionPlanItem(ctx, planItem, "in_progress");
    }
    const data = plugin.start(ctx, { ...req.body, nodeCode: req.body?.nodeCode ?? planItem?.nodeCode });
    const session = { id: uuid(), tenantId: ctx.tenant.id, userId: ctx.actor.user.id, packId: ctx.manifest.pack_id, type: req.params.type, status: "active", planItemId: planItem?.id ?? null, inputMode: req.body?.inputMode ?? null, createdAt: clock.iso(), data };
    db.activitySessions.push(session);
    persist();
    return { status: 201, data: projectSession(session, ctx) };
  },

  "GET /activities/sessions/:id": (req) => {
    const ctx = tenantContext(req);
    const session = findOwned(getDb().activitySessions, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    return { status: 200, data: projectSession(session, packContext(req, session.packId)) };
  },

  // ---- quiz: objective answers are evaluated by the API from the answer key; AI only explains
  "POST /activities/quiz/:id/answer": (req) => {
    const { session, ctx } = sessionFor(req, "quiz");
    if (session.status !== "active") throw fail(409, "INVALID_STATE_TRANSITION");
    const { itemId, answer, wantExplanation = true } = req.body ?? {};
    if (!session.data.itemIds.includes(itemId)) throw notFound();
    const question = questionById(ctx.pack, itemId);
    if (!question.options.some((option) => option.id === answer)) throw validation({ answer: "invalid_option" });
    if (session.data.answered[itemId]) return { status: 200, data: session.data.answered[itemId] };
    const isCorrect = answer === question.answer;
    let explanation = null;
    let explanationStatus = "not_requested";
    if (wantExplanation) {
      const language = languageOf(ctx, req.body?.preferredLanguage);
      try {
        const result = callAi({ ctx: { ...ctx, user: ctx.actor.user, packId: ctx.manifest.pack_id }, feature: "quiz_explanation", limitKey: "quiz_explanations", input: { stem: question.stem, correct: question.answer, explanation: question.explanation, language }, cacheKey: `${question.id}|${language}`, simulate: simulate.quizExplanation });
        explanation = { text: result.output.explanation, cached: result.cached, source: "ai_simulated" };
        explanationStatus = "ok";
      } catch (error) {
        explanation = { text: question.explanation, cached: true, source: "authored" };
        explanationStatus = error.code === "RATE_LIMITED" || error.code === "QUOTA_EXCEEDED" ? "limit_reached" : "fallback";
      }
    }
    const result = { itemId, answer, isCorrect, correctOptionId: question.answer, explanation, explanationStatus };
    session.data.answered[itemId] = result;
    recordResponses(ctx, [{ node: question.node, score: isCorrect ? 1 : 0, difficulty: question.difficulty }], "quiz");
    persist();
    return { status: 200, data: result };
  },

  "POST /activities/quiz/:id/complete": (req) => {
    const { session, ctx } = sessionFor(req, "quiz");
    if (session.status === "closed") return { status: 200, data: session.data.summary };
    const answered = Object.values(session.data.answered);
    const correct = answered.filter((item) => item.isCorrect).length;
    session.status = "closed";
    const total = session.data.itemIds.length;
    session.data.summary = { correct, answered: answered.length, total, planItem: completePlanItem(ctx, session, answered.length ? "completed" : "skipped") };
    persist();
    return { status: 200, data: session.data.summary };
  },

  // ---- lesson
  "POST /activities/lesson/:id/complete": (req) => {
    const { session, ctx } = sessionFor(req, "lesson");
    if (session.status === "closed") return { status: 200, data: session.data.result };
    const lesson = ctx.pack.content.lessons.find((item) => item.id === session.data.lessonId);
    let check = null;
    if (lesson.check_question && req.body?.checkAnswer) {
      const question = questionById(ctx.pack, lesson.check_question);
      check = { isCorrect: req.body.checkAnswer === question.answer, correctOptionId: question.answer, explanation: question.explanation };
      recordResponses(ctx, [{ node: question.node, score: check.isCorrect ? 1 : 0, difficulty: question.difficulty }], "lesson");
    }
    session.status = "closed";
    session.data.checkAnswered = check;
    session.data.result = { check, planItem: completePlanItem(ctx, session) };
    persist();
    return { status: 200, data: session.data.result };
  },

  // ---- code (sandbox jobs; hidden tests never returned)
  "POST /activities/code/:id/run": (req) => codeJob(req, "run"),
  "POST /activities/code/:id/submit": (req) => codeJob(req, "submit"),

  "GET /code-jobs/:id": (req) => {
    const ctx = tenantContext(req);
    const db = getDb();
    const job = findOwned(db.codeJobs, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    const session = db.activitySessions.find((item) => item.id === job.sessionId);
    const pctx = packContext(req, session.packId);
    const problem = pctx.pack.content.coding_problems.find((item) => item.id === session.data.problemId);
    const projected = projectJob(job, problem);
    if (job.kind === "submit" && ["passed", "failed"].includes(job.status) && !job.recorded) {
      job.recorded = true;
      const passRate = job.outcome.total ? job.outcome.passed / job.outcome.total : 0;
      const hintPenalty = Math.min(0.3, session.data.hintsUsed * 0.1) + (session.data.solutionRevealed ? 0.3 : 0);
      recordResponses(pctx, [{ node: problem.node, score: Math.max(0, passRate - hintPenalty), difficulty: problem.difficulty }], "code");
      if (job.status === "passed") { session.status = "closed"; completePlanItem(pctx, session); }
    }
    persist();
    return { status: 200, data: projected };
  },

  "POST /code-jobs/:id/cancel": (req) => {
    const ctx = tenantContext(req);
    const job = findOwned(getDb().codeJobs, req.params.id, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    cancelJob(job);
    return { status: 200, data: { id: job.id, status: job.status } };
  },

  "POST /activities/code/:id/hint": (req) => {
    const { session, ctx } = sessionFor(req, "code");
    const problem = ctx.pack.content.coding_problems.find((item) => item.id === session.data.problemId);
    const level = Number(req.body?.level);
    const max = problem.hints.length;
    if (level === max + 1) {
      // Full solution only after the full hint ladder AND an explicit request.
      if (session.data.hintsUsed < max || req.body?.confirmSolution !== true) throw fail(409, "INVALID_STATE_TRANSITION", { details: { reason: "solution_locked", hintsUsed: session.data.hintsUsed } });
      session.data.solutionRevealed = true;
      persist();
      return { status: 200, data: { level, solution: problem.solution, note: "solution_after_hints" } };
    }
    if (level !== session.data.hintsUsed + 1 || level > max) throw fail(409, "INVALID_STATE_TRANSITION", { details: { nextLevel: session.data.hintsUsed + 1 } });
    const result = callAi({ ctx: { ...ctx, user: ctx.actor.user, packId: ctx.manifest.pack_id }, feature: "code_hint", limitKey: "code_hints", input: { problemId: problem.id, level, hints: problem.hints }, cacheKey: `${problem.id}|${level}`, simulate: simulate.codeHint });
    session.data.hintsUsed = level;
    persist();
    return { status: 200, data: { level, hint: result.output.hint, cached: result.cached } };
  },

  "POST /activities/code/:id/explain": (req) => {
    const { session, ctx } = sessionFor(req, "code");
    const db = getDb();
    const job = findOwned(db.codeJobs, req.body?.jobId, { userId: ctx.actor.user.id, tenantId: ctx.tenant.id });
    if (job.sessionId !== session.id || !["passed", "failed"].includes(job.status)) throw fail(409, "INVALID_STATE_TRANSITION");
    const result = callAi({ ctx: { ...ctx, user: ctx.actor.user, packId: ctx.manifest.pack_id }, feature: "error_explanation", limitKey: "error_explanations", input: { passed: job.outcome.passed, total: job.outcome.total, loops: job.loops }, simulate: simulate.errorExplanation });
    return { status: 200, data: result.output };
  },

  // ---- conversation (interview, role-play, tutor)
  "POST /activities/conversation/:id/turn": (req) => {
    const { session, ctx } = sessionFor(req, "conversation");
    const db = getDb();
    const data = session.data;
    const { text, clientTurnId } = req.body ?? {};
    const textError = validateFreeText(text, { max: POLICY_BOUNDS.MAX_CONVERSATION_CHARS });
    const fieldErrors = {};
    if (textError) fieldErrors.text = textError;
    if (typeof clientTurnId !== "string" || !/^[0-9a-f-]{36}$/i.test(clientTurnId)) fieldErrors.clientTurnId = "invalid";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);

    const duplicate = db.conversationTurns.find((turn) => turn.sessionId === session.id && turn.clientTurnId === clientTurnId);
    const turns = db.conversationTurns.filter((turn) => turn.sessionId === session.id);
    const used = turns.filter((turn) => turn.countsAsTurn).length;
    const presentNow = () => plugins.conversation.present(session, ctx);
    if (duplicate) return { status: 200, data: { turn: projectTurn(duplicate), conversation: presentNow(), replayed: true } };
    if (data.status !== "open") throw fail(409, "INVALID_STATE_TRANSITION", { details: { status: data.status } });
    if (used >= data.maxTurns) {
      data.status = "limit_reached";
      persist();
      throw fail(429, "RATE_LIMITED", { details: { feature: "conversation_turns", limit: data.maxTurns, remaining: 0 } });
    }

    const language = languageOf(ctx, req.body?.preferredLanguage);
    const baseCtx = { ...ctx, user: ctx.actor.user, packId: ctx.manifest.pack_id };
    let reply;
    let kind = "reply";
    let countsAsTurn = true;
    let allowedTopics = null;
    let feature;
    let simulateFn;
    let input;

    if (data.mode === "technical_interview") {
      const set = ctx.pack.content.interview_sets.find((item) => item.id === data.scenarioId);
      const question = set.questions.find((item) => item.id === data.questionIds[data.questionIndex]);
      feature = "interview_turn";
      input = { subject: set.title.en, question: question.text, keyPoints: question.key_points, followUpUsed: data.followUpUsed };
      simulateFn = (grounded) => simulate.interviewTurn({ learnerText: grounded.learnerText, keyPoints: grounded.keyPoints, followUpUsed: grounded.followUpUsed });
    } else if (data.mode === "role_play") {
      const scenario = ctx.pack.content.roleplay_scenarios.find((item) => item.id === data.scenarioId);
      feature = "roleplay_turn";
      input = { scenario: scenario.title.en, level: scenario.level, turnNo: used + 1 };
      simulateFn = (grounded) => simulate.roleplayTurn({ learnerText: grounded.learnerText, scenario, turnNo: grounded.turnNo });
    } else {
      const scenario = ctx.pack.content.tutor_scenarios.find((item) => item.id === data.scenarioId);
      allowedTopics = scenario.allowed_topics;
      feature = "tutor_turn";
      const lessons = (ctx.pack.content.lessons ?? []).map((lesson) => ({ body: lesson.body.en, keywords: lesson.title.en.toLowerCase().split(/\W+/).filter((word) => word.length > 3) }));
      input = { lessons };
      simulateFn = (grounded) => simulate.tutorTurn({ learnerText: grounded.learnerText, lessons: grounded.lessons });
    }

    const result = callAi({ ctx: baseCtx, feature, limitKey: "conversation_turns", input: { ...input, language }, learnerText: text, allowedTopics, simulate: simulateFn });

    if (result.safety === "crisis") {
      kind = "escalation";
      countsAsTurn = false;
      reply = { message: result.output.message[language] ?? result.output.message.en, helplines: result.output.helplines };
    } else if (result.safety === "block") {
      kind = "blocked";
      countsAsTurn = false;
      data.status = "blocked";
      reply = { message: "safe_block" };
    } else if (result.safety === "redirect") {
      kind = "redirect";
      countsAsTurn = false;
      reply = { message: ctx.prompts.refusal?.[language] ?? ctx.prompts.refusal?.en ?? "Let's stay on today's practice.", reason: result.reason };
    } else {
      reply = result.output;
      if (data.mode === "technical_interview") {
        data.scores ??= [];
        data.scores.push({ questionId: data.questionIds[data.questionIndex], scores: result.output.scores });
        if (result.output.follow_up && !data.followUpUsed) data.followUpUsed = true;
        else {
          data.questionIndex += 1;
          data.followUpUsed = false;
          const set = ctx.pack.content.interview_sets.find((item) => item.id === data.scenarioId);
          const next = set.questions.find((item) => item.id === data.questionIds[data.questionIndex]);
          reply = { ...reply, next_question: next ? next.text : null };
          if (!next) data.status = "closed";
        }
      }
    }
    const turn = { sessionId: session.id, turnNo: turns.length + 1, clientTurnId, learnerText: String(text).trim(), reply, kind, countsAsTurn, language, createdAt: clock.iso() };
    db.conversationTurns.push(turn);
    if (data.status === "open" && used + (countsAsTurn ? 1 : 0) >= data.maxTurns) data.status = "limit_reached";
    persist();
    return { status: 200, data: { turn: projectTurn(turn), conversation: presentNow() } };
  },

  "POST /activities/conversation/:id/end": (req) => {
    const { session, ctx } = sessionFor(req, "conversation");
    const data = session.data;
    if (data.report) return { status: 200, data: data.report };
    const db = getDb();
    const turns = db.conversationTurns.filter((turn) => turn.sessionId === session.id && turn.kind === "reply");
    let report;
    if (data.mode === "technical_interview") {
      const scored = data.scores ?? [];
      const keys = ["correctness", "completeness", "clarity", "depth"];
      const averages = Object.fromEntries(keys.map((key) => [key, scored.length ? Math.round((scored.reduce((sum, item) => sum + item.scores[key], 0) / scored.length) * 10) / 10 : 0]));
      const strengths = keys.filter((key) => averages[key] >= 3.5);
      const gaps = keys.filter((key) => averages[key] < 2.5);
      const set = ctx.pack.content.interview_sets.find((item) => item.id === data.scenarioId);
      const weakQuestions = scored.filter((item) => (item.scores.correctness + item.scores.completeness) / 2 < 3).map((item) => set.questions.find((question) => question.id === item.questionId)?.text).filter(Boolean);
      report = { mode: data.mode, questionsAnswered: scored.length, averages, strengths, gaps, revisionTopics: weakQuestions.slice(0, 3), rubricScale: "0-5" };
      if (scored.length) recordResponses(ctx, [{ node: data.nodeCode, score: (averages.correctness + averages.completeness + averages.clarity + averages.depth) / 20, difficulty: data.difficulty ?? 1 }], "conversation");
    } else if (data.mode === "role_play") {
      const corrections = turns.flatMap((turn) => turn.reply.corrections ?? []);
      report = { mode: data.mode, turns: turns.length, corrections: corrections.slice(0, 6), encouragement: "well_done" };
      if (turns.length) recordResponses(ctx, [{ node: data.nodeCode, score: Math.max(0.4, 1 - corrections.length * 0.1), difficulty: 1 }], "conversation");
    } else {
      report = { mode: data.mode, turns: turns.length };
    }
    data.report = report;
    data.status = "closed";
    session.status = "closed";
    report.planItem = completePlanItem(ctx, session, turns.length ? "completed" : "skipped");
    persist();
    return { status: 200, data: report };
  },

  // ---- speaking (browser recognition transcript only; audio is never uploaded)
  "POST /activities/speaking/:id/attempt": (req) => {
    const { session, ctx } = sessionFor(req, "speaking");
    const view = plugins.speaking.present(session, ctx);
    const { transcript, durationSeconds, inputMode } = req.body ?? {};
    const fieldErrors = {};
    if (validateFreeText(transcript, { max: 500 })) fieldErrors.transcript = "required";
    if (!Number.isInteger(durationSeconds) || durationSeconds < 0) fieldErrors.durationSeconds = "required";
    else if (inputMode === "voice" && durationSeconds > view.maxSecondsPerAttempt) fieldErrors.durationSeconds = "over_cap";
    if (!["voice", "text"].includes(inputMode)) fieldErrors.inputMode = "invalid";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors, { maxSeconds: view.maxSecondsPerAttempt });
    if (inputMode === "voice" && view.remainingSecondsToday <= 0) throw fail(429, "RATE_LIMITED", { details: { feature: "speaking_seconds", remaining: 0 } });
    const result = callAi({ ctx: { ...ctx, user: ctx.actor.user, packId: ctx.manifest.pack_id }, feature: "speaking_feedback", limitKey: "speaking_feedback", input: { transcript, keyWords: view.prompt.keyWords }, simulate: simulate.speakingFeedback, countsAgainstLimit: false });
    const db = getDb();
    if (inputMode === "voice") db.speechUsage.push({ id: uuid(), tenantId: ctx.tenant.id, userId: ctx.actor.user.id, packId: ctx.manifest.pack_id, type: "browser_recognition", seconds: durationSeconds, costMicros: 0, at: clock.iso() });
    const feedback = { clarity: result.output.clarity, keyWordsFound: result.output.key_words_found, tip: result.output.tip, inputMode };
    session.data.attempts.push(feedback);
    const score = view.prompt.keyWords.length ? feedback.keyWordsFound.length / view.prompt.keyWords.length : 0;
    recordResponses(ctx, [{ node: view.nodeCode, score, difficulty: 1 }], "speaking");
    persist();
    return { status: 200, data: { feedback, remainingSecondsToday: plugins.speaking.present(session, ctx).remainingSecondsToday } };
  },

  "POST /activities/speaking/:id/complete": (req) => {
    const { session, ctx } = sessionFor(req, "speaking");
    session.status = "closed";
    const planItem = completePlanItem(ctx, session, session.data.attempts.length ? "completed" : "skipped");
    persist();
    return { status: 200, data: { attempts: session.data.attempts.length, planItem } };
  },

  // ---- reflection / check-in (P1)
  "POST /activities/reflection/:id/submit": (req) => {
    const { session } = sessionFor(req, "reflection");
    const { confidence, wentWell } = req.body ?? {};
    const fieldErrors = {};
    if (!Number.isInteger(confidence) || confidence < 1 || confidence > 5) fieldErrors.confidence = "out_of_range";
    if (wentWell && validateFreeText(wentWell, { max: 500 })) fieldErrors.wentWell = "too_long";
    if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
    session.data.answers = { confidence, wentWell: wentWell ? String(wentWell).trim() : null, at: clock.iso() };
    session.status = "closed";
    persist();
    return { status: 200, data: { saved: true } };
  },

  "GET /learners/me/reflections": (req) => {
    const ctx = packContext(req, req.query.get("packId"));
    const rows = getDb().activitySessions.filter((session) => session.type === "reflection" && session.userId === ctx.actor.user.id && session.tenantId === ctx.tenant.id && session.packId === ctx.manifest.pack_id && session.data.answers);
    return { status: 200, data: rows.map((session) => ({ id: session.id, confidence: session.data.answers.confidence, at: session.data.answers.at })) };
  },
};

function codeJob(req, kind) {
  const { session, ctx } = sessionFor(req, "code");
  const { source, language } = req.body ?? {};
  const settings = ctx.manifest.activities.find((activity) => activity.type === "code").settings;
  const fieldErrors = {};
  if (typeof source !== "string" || !source.trim()) fieldErrors.source = "required";
  else if (byteLength(source) > settings.max_source_bytes) fieldErrors.source = "too_large";
  if (!settings.languages.includes(language)) fieldErrors.language = "unsupported_language";
  if (Object.keys(fieldErrors).length) throw validation(fieldErrors);
  const problem = ctx.pack.content.coding_problems.find((item) => item.id === session.data.problemId);
  const job = createJob({ tenantId: ctx.tenant.id, userId: ctx.actor.user.id, session, problem, language, source, kind });
  if (kind === "submit") session.data.submissions += 1;
  persist();
  return { status: 202, data: { job: projectJob(job, problem) }, headers: { Location: `/api/v1/code-jobs/${job.id}` }, meta: { location: `/code-jobs/${job.id}` } };
}
