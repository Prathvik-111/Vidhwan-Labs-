// Simulated sandbox queue. Source code is NEVER executed here (contract §4 "Code"): a real
// deployment forwards jobs to an isolated runner (e.g. Judge0) with CPU, memory, time and
// network limits. This stand-in walks the job state machine and returns a deterministic
// verdict from static signals so the UI flow (queued → running → final) is fully exercisable.
import { clock, getDb, persist } from "./db.js";
import { fail } from "./core.js";
import { uuid } from "../shared/validation.js";

const QUEUE_MS = 700;
const RUN_MS = 1300;

function verdict(problem, language, source, kind) {
  const fnName = problem.function_name[language];
  const starter = problem.starter[language];
  if (/while\s*\(?\s*true\s*\)?\s*:?/i.test(source) && !/break|return/.test(source)) return { status: "timed_out" };
  const normalized = source.replace(/\s+/g, "");
  const hasFunction = source.includes(fnName);
  const untouched = normalized === starter.replace(/\s+/g, "");
  const signals = problem.judge_signals ?? { required_any: [], required_all: [] };
  const anyOk = !signals.required_any?.length || signals.required_any.some((token) => source.includes(token));
  const allOk = (signals.required_all ?? []).every((token) => source.includes(token));
  const hasBody = !/^\s*(pass|return\s+(new\s+int\[0\]|false|0)\s*;?)\s*$/m.test(source.split("\n").slice(1).join("\n").trim());
  const total = kind === "run" ? problem.examples.length : problem.hidden_test_count;
  let passed = 0;
  if (!untouched && hasFunction && hasBody) passed = anyOk && allOk ? total : Math.max(0, Math.floor(total / 3));
  return { status: passed === total ? "passed" : "failed", passed, total };
}

export function createJob({ tenantId, userId, session, problem, language, source, kind }) {
  const db = getDb();
  if (db.flags.simulateSandboxOutage) throw fail(503, "SANDBOX_UNAVAILABLE");
  const job = {
    id: uuid(), tenantId, userId, sessionId: session.id, kind, language, createdAt: clock.iso(), status: "queued",
    queuedAt: clock.now().getTime(), sourceBytes: source.length, outcome: verdict(problem, language, source, kind), loops: (source.match(/\bfor\b|\bwhile\b/g) ?? []).length,
    cancelled: false,
  };
  db.codeJobs.push(job);
  persist();
  return job;
}

/** Advance a job by elapsed time and project it for the learner (no tests, no infra names). */
export function projectJob(job, problem) {
  if (!["passed", "failed", "timed_out", "cancelled", "unavailable"].includes(job.status)) {
    const elapsed = clock.now().getTime() - job.queuedAt;
    if (job.cancelled) job.status = "cancelled";
    else if (elapsed >= QUEUE_MS + RUN_MS) job.status = job.outcome.status;
    else if (elapsed >= QUEUE_MS) job.status = "running";
  }
  const base = { id: job.id, kind: job.kind, status: job.status, language: job.language, createdAt: job.createdAt, limits: { timeSeconds: 2, memoryLimitKb: 128000, network: false }, simulated: true };
  if (job.status === "passed" || job.status === "failed") {
    if (job.kind === "run") {
      base.result = { sampleResults: problem.examples.map((example, index) => ({ input: example.input, expected: example.output, passed: index < job.outcome.passed })) };
    } else {
      base.result = { passedCount: job.outcome.passed, totalCount: job.outcome.total };
    }
  }
  if (job.status === "timed_out") base.result = { message: "time_limit" };
  base.retryable = job.status === "timed_out" || job.status === "unavailable";
  return base;
}

export function cancelJob(job) {
  if (job.status !== "queued") throw fail(409, "INVALID_STATE_TRANSITION", { details: { status: job.status } });
  const elapsed = clock.now().getTime() - job.queuedAt;
  if (elapsed >= QUEUE_MS) throw fail(409, "INVALID_STATE_TRANSITION", { details: { status: "running" } });
  job.cancelled = true;
  job.status = "cancelled";
  persist();
  return job;
}
