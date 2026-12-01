// Resource state machines visible to the frontend (contract §12). The server is the
// authority; the UI only renders listed states and treats terminal states as read-only.

export const MACHINES = Object.freeze({
  assessment: {
    initial: "draft",
    transitions: {
      draft: ["in_progress", "abandoned"],
      in_progress: ["submitted", "expired", "abandoned"],
      submitted: [],
      expired: [],
      abandoned: [],
    },
  },
  planItem: {
    initial: "scheduled",
    transitions: {
      scheduled: ["in_progress", "completed", "skipped", "failed", "superseded"],
      in_progress: ["completed", "skipped", "failed", "superseded"],
      completed: [],
      skipped: [],
      failed: [],
      superseded: [],
    },
  },
  codeJob: {
    initial: "created",
    transitions: {
      created: ["queued", "unavailable", "cancelled"],
      queued: ["running", "cancelled", "unavailable", "timed_out"],
      running: ["passed", "failed", "timed_out", "unavailable"],
      passed: [],
      failed: [],
      timed_out: [],
      cancelled: [],
      unavailable: [],
    },
  },
  conversation: {
    initial: "open",
    transitions: {
      open: ["limit_reached", "closed", "blocked"],
      limit_reached: ["closed"],
      closed: [],
      blocked: [],
    },
  },
  upload: {
    initial: "selected",
    transitions: {
      selected: ["signing", "deleted"],
      signing: ["uploading", "rejected", "deleted"],
      uploading: ["processing", "rejected", "deleted"],
      processing: ["clean", "rejected", "deleted"],
      clean: ["deleted"],
      rejected: ["deleted"],
      deleted: [],
    },
  },
  deletionRequest: {
    initial: "requested",
    transitions: {
      requested: ["processing", "rejected_needs_support"],
      processing: ["completed", "rejected_needs_support"],
      completed: [],
      rejected_needs_support: [],
    },
  },
});

export function canTransition(machine, from, to) {
  const definition = MACHINES[machine];
  if (!definition) throw new Error(`Unknown state machine "${machine}"`);
  return Boolean(definition.transitions[from]?.includes(to));
}

export function isTerminal(machine, state) {
  const definition = MACHINES[machine];
  return Boolean(definition && Array.isArray(definition.transitions[state]) && definition.transitions[state].length === 0);
}

export const TERMINAL_PLAN_STATUSES = new Set(["completed", "skipped", "failed", "superseded"]);
export const TERMINAL_CODE_JOB_STATUSES = new Set(["passed", "failed", "timed_out", "cancelled", "unavailable"]);
export const RETRYABLE_CODE_JOB_STATUSES = new Set(["timed_out", "unavailable"]);
