import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Check, CircleX, Lightbulb, Mic, Send, Square, LifeBuoy } from "lucide-react";
import { api, usingMockApi } from "../../services/apiClient.js";
import { trackProductEvent } from "../../services/observability.js";
import { byteLength, POLICY_BOUNDS, uuid } from "../../shared/validation.js";
import { useSession, useUnsavedDraft } from "../state/session.jsx";
import { useApiQuery, useDocumentTitle, useOnline } from "../state/hooks.js";
import { pickText } from "../i18n.js";
import { useLabel, useTopicName } from "../components/learner.jsx";
import { Button, Card, Dialog, ErrorBanner, Field, Notice, PageHeader, Skeleton, StatusPill } from "../components/ui.jsx";
import { UsageMeter } from "../components/UsageMeter.jsx";
import { NotFoundView, PageError } from "../components/Guards.jsx";

const VIEWS = {};

export function ActivityPage() {
  const { type, sessionId } = useParams();
  const { t } = useTranslation();
  useDocumentTitle(t(`activity.type.${type}`, { defaultValue: t("nav.practice") }));
  const query = useApiQuery(`session:${sessionId}`, `activities/sessions/${sessionId}`);
  const View = VIEWS[type];
  if (!View) return <NotFoundView />;
  if (query.error) return <PageError error={query.error} onRetry={query.refetch} />;
  if (!query.data) return <div className="vc-page"><Skeleton lines={6} /></div>;
  if (query.data.type !== type) return <NotFoundView />;
  return <View session={query.data} refetch={query.refetch} setSession={query.setData} />;
}

function ActivityHeader({ session, children }) {
  const { t } = useTranslation();
  const topicName = useTopicName();
  return (
    <PageHeader kicker={t(`activity.type.${session.type}`)} title={session.nodeCode ? topicName(session.nodeCode) : t(`activity.type.${session.type}`)}>
      {children}
      <Link className="vc-btn vc-btn-ghost" to="/app/plan">{t("activity.backToPlan")}</Link>
    </PageHeader>
  );
}

function Finished({ title, children }) {
  const { t } = useTranslation();
  return (
    <Card className="vc-finished">
      <Check size={26} aria-hidden="true" />
      <h2>{title}</h2>
      {children}
      <div className="vc-form-actions"><Link className="vc-btn vc-btn-primary" to="/app/plan">{t("activity.backToPlan")}</Link><Link className="vc-btn vc-btn-ghost" to="/app/progress">{t("nav.progress")}</Link></div>
    </Card>
  );
}

// ---------------------------------------------------------------- quiz
function QuizView({ session }) {
  const { t } = useTranslation();
  const [answered, setAnswered] = useState(session.answered ?? {});
  const [index, setIndex] = useState(() => Math.max(0, session.items.findIndex((item) => !session.answered?.[item.itemId])));
  const [choice, setChoice] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [summary, setSummary] = useState(session.status === "closed" ? { done: true } : null);
  const item = session.items[index];
  const result = item && answered[item.itemId];

  const check = async () => {
    if (!choice || pending) return;
    setPending(true);
    setError(null);
    try {
      const { data } = await api.post(`activities/quiz/${session.id}/answer`, { itemId: item.itemId, answer: choice });
      setAnswered((current) => ({ ...current, [item.itemId]: data }));
    } catch (caught) { setError(caught); } finally { setPending(false); }
  };
  const finish = async () => {
    setPending(true);
    try {
      const { data } = await api.post(`activities/quiz/${session.id}/complete`, {});
      trackProductEvent("activity_completed", { activityType: "quiz" });
      setSummary(data);
    } catch (caught) { setError(caught); } finally { setPending(false); }
  };
  if (summary) {
    const correct = Object.values(answered).filter((entry) => entry.isCorrect).length;
    return <div className="vc-page"><ActivityHeader session={session} /><Finished title={t("quiz.doneTitle")}><p>{t("quiz.doneBody", { correct, total: Object.keys(answered).length || session.items.length })}</p></Finished></div>;
  }
  return (
    <div className="vc-page">
      <ActivityHeader session={session} />
      <p className="vc-hint">{t("quiz.progress", { current: index + 1, total: session.items.length })}</p>
      <ErrorBanner error={error} onRetry={check} onDismiss={() => setError(null)} />
      {error?.code === "NETWORK_ERROR" && <Notice tone="warn">{t("quiz.notSubmitted")}</Notice>}
      <Card>
        <fieldset className="vc-question" disabled={Boolean(result)}>
          <legend>{item.stem}</legend>
          {item.audioRef === null && /transcript/i.test(item.stem) && <p className="vc-hint">{t("quiz.transcriptNote")}</p>}
          {item.options.map((option) => {
            const state = result ? (option.id === result.correctOptionId ? "correct" : option.id === result.answer ? "wrong" : "") : "";
            return (
              <label key={option.id} className={`vc-option ${(result ? result.answer : choice) === option.id ? "selected" : ""} ${state}`}>
                <input type="radio" name={item.itemId} checked={(result ? result.answer : choice) === option.id} onChange={() => setChoice(option.id)} />
                <span>{option.text}</span>
                {state === "correct" && <Check size={16} aria-label={t("quiz.correctAnswer")} />}
                {state === "wrong" && <CircleX size={16} aria-label={t("quiz.yourAnswer")} />}
              </label>
            );
          })}
        </fieldset>
        {result && (
          <div className={`vc-feedback ${result.isCorrect ? "vc-feedback-good" : "vc-feedback-try"}`} role="status">
            <strong>{result.isCorrect ? t("quiz.correct") : t("quiz.notQuite")}</strong>
            {result.explanation && <p>{result.explanation.text}</p>}
            {result.explanation && <p className="vc-hint">{t(`quiz.source.${result.explanation.source}`)}{result.explanation.cached ? ` · ${t("quiz.cached")}` : ""}{result.explanationStatus === "limit_reached" ? ` · ${t("quiz.limitReached")}` : ""}</p>}
          </div>
        )}
        <div className="vc-form-actions">
          {!result ? <Button pending={pending} disabled={!choice} onClick={check}>{t("quiz.check")}</Button>
            : index < session.items.length - 1 ? <Button onClick={() => { setIndex(index + 1); setChoice(null); }}>{t("common.next")}</Button>
              : <Button pending={pending} onClick={finish}>{t("activity.finish")}</Button>}
        </div>
      </Card>
    </div>
  );
}
VIEWS.quiz = QuizView;

// ---------------------------------------------------------------- lesson
function LessonView({ session }) {
  const { t, i18n } = useTranslation();
  const { manifest } = useSession();
  const [choice, setChoice] = useState(null);
  const [result, setResult] = useState(session.status === "closed" ? { check: session.checkAnswered } : null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const complete = async () => {
    setPending(true);
    setError(null);
    try {
      const { data } = await api.post(`activities/lesson/${session.id}/complete`, { checkAnswer: choice });
      trackProductEvent("activity_completed", { activityType: "lesson" });
      setResult(data);
    } catch (caught) { setError(caught); } finally { setPending(false); }
  };
  return (
    <div className="vc-page">
      <ActivityHeader session={session} />
      <ErrorBanner error={error} onRetry={complete} />
      <Card kicker={t("common.minutes", { count: session.lesson.minutes })} title={pickText(session.lesson.title, i18n.language, manifest?.defaultLanguage)}>
        <p className="vc-lesson-body" lang={i18n.language}>{pickText(session.lesson.body, i18n.language, manifest?.defaultLanguage)}</p>
      </Card>
      {session.checkQuestion && (
        <Card kicker={t("lesson.checkKicker")}>
          <fieldset className="vc-question" disabled={Boolean(result)}>
            <legend>{session.checkQuestion.stem}</legend>
            {session.checkQuestion.options.map((option) => {
              const state = result?.check ? (option.id === result.check.correctOptionId ? "correct" : "") : "";
              return <label key={option.id} className={`vc-option ${choice === option.id ? "selected" : ""} ${state}`}><input type="radio" name="check" checked={choice === option.id} onChange={() => setChoice(option.id)} /><span>{option.text}</span></label>;
            })}
          </fieldset>
          {result?.check && <div className={`vc-feedback ${result.check.isCorrect ? "vc-feedback-good" : "vc-feedback-try"}`} role="status"><strong>{result.check.isCorrect ? t("quiz.correct") : t("quiz.notQuite")}</strong><p>{result.check.explanation}</p></div>}
        </Card>
      )}
      {result ? <Finished title={t("lesson.doneTitle")} /> : <div className="vc-form-actions"><Button pending={pending} onClick={complete}>{t("activity.finish")}</Button></div>}
    </div>
  );
}
VIEWS.lesson = LessonView;

// ---------------------------------------------------------------- code
const codeDraftKey = (id) => `vidhwan-code-draft-${id}`;
function CodeView({ session, setSession }) {
  const { t } = useTranslation();
  const problem = session.problem;
  const [language, setLanguage] = useState(session.languages[0]);
  const [source, setSource] = useState(() => { try { return sessionStorage.getItem(codeDraftKey(session.id)) ?? problem.starter[session.languages[0]]; } catch { return problem.starter[session.languages[0]]; } });
  const [job, setJob] = useState(null);
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null);
  const [explanation, setExplanation] = useState(null);
  const [solutionConfirm, setSolutionConfirm] = useState(false);
  const submitKey = useRef({ source: null, key: null });
  const tooLarge = byteLength(source) > session.maxSourceBytes;

  useUnsavedDraft(source !== problem.starter[language], `code:${session.id}`);
  useEffect(() => { try { sessionStorage.setItem(codeDraftKey(session.id), source); } catch { /* ignore */ } }, [session.id, source]);

  useEffect(() => {
    if (!job || ["passed", "failed", "timed_out", "cancelled", "unavailable"].includes(job.status)) return undefined;
    const timer = setTimeout(async () => {
      try { setJob((await api.get(`code-jobs/${job.id}`)).data); } catch (caught) { setError(caught); }
    }, 1000);
    return () => clearTimeout(timer);
  }, [job]);

  const runJob = async (kind) => {
    if (tooLarge || pending) return;
    setPending(kind);
    setError(null);
    setExplanation(null);
    try {
      let key;
      if (kind === "submit") {
        // Same source => same idempotency key, so a network retry never creates a second submission.
        if (submitKey.current.source !== source) submitKey.current = { source, key: `code-${uuid()}` };
        key = submitKey.current.key;
      }
      const { data } = await api.post(`activities/code/${session.id}/${kind}`, { source, language }, { idempotencyKey: key });
      setJob(data.job);
      if (kind === "submit") trackProductEvent("activity_started", { activityType: "code_submit" });
    } catch (caught) { setError(caught); } finally { setPending(null); }
  };
  const cancel = async () => {
    try { setJob({ ...job, ...(await api.post(`code-jobs/${job.id}/cancel`, {})).data }); } catch (caught) { setError(caught); }
  };
  const hint = async (level, confirmSolution = false) => {
    setPending("hint");
    setError(null);
    try {
      const { data } = await api.post(`activities/code/${session.id}/hint`, { level, confirmSolution });
      setSession((current) => data.solution ? { ...current, solution: data.solution } : { ...current, hintsUsed: level, hints: [...current.hints, data.hint] });
      setSolutionConfirm(false);
    } catch (caught) { setError(caught); } finally { setPending(null); }
  };
  const explain = async () => {
    setPending("explain");
    try { setExplanation((await api.post(`activities/code/${session.id}/explain`, { jobId: job.id })).data); } catch (caught) { setError(caught); } finally { setPending(null); }
  };
  const onKeyDown = (event) => {
    if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      const { selectionStart, selectionEnd } = event.currentTarget;
      const next = `${source.slice(0, selectionStart)}    ${source.slice(selectionEnd)}`;
      setSource(next);
      requestAnimationFrame(() => { event.target.selectionStart = event.target.selectionEnd = selectionStart + 4; });
    }
  };
  const final = job && ["passed", "failed", "timed_out", "cancelled", "unavailable"].includes(job.status);
  return (
    <div className="vc-page">
      <ActivityHeader session={session} />
      <Notice>{t(usingMockApi ? "code.demoNotice" : "code.runnerNotice")}</Notice>
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      <div className="vc-coding-workspace vc-coding">
        <div className="vc-coding-description">
          <div className="vc-coding-status"><span>{t(`code.difficulty.${problem.difficulty}`)}</span><em>{t("code.testCount", { count: problem.testCount })}</em></div>
          <h2>{problem.title}</h2>
          <p>{problem.statement}</p>
          {problem.examples.map((example, index) => <div className="vc-example-card" key={index}><span>{t("code.example", { n: index + 1 })}</span><code>{example.input}<br />→ {example.output}</code></div>)}
          <ul className="vc-hint vc-constraints">{problem.constraints.map((item) => <li key={item}>{item}</li>)}</ul>
          <div className="vc-hints">
            <h3><Lightbulb size={14} aria-hidden="true" /> {t("code.hintLadder")}</h3>
            {session.hints.map((text, index) => <p key={index} className="vc-coding-hint"><strong>{t(`code.hintLevel.${index + 1}`)}:</strong> {text}</p>)}
            {session.hintsUsed < session.maxHintLevel && <Button variant="secondary" pending={pending === "hint"} onClick={() => hint(session.hintsUsed + 1)}>{t("code.getHint", { level: t(`code.hintLevel.${session.hintsUsed + 1}`) })}</Button>}
            {session.hintsUsed >= session.maxHintLevel && !session.solution && <Button variant="ghost" onClick={() => setSolutionConfirm(true)}>{t("code.showSolution")}</Button>}
            {session.solution && <pre className="vc-solution" aria-label={t("code.solution")}><code>{session.solution[language]}</code></pre>}
            <UsageMeter packId={session.packId} features={["code_hints", "error_explanations"]} compact />
          </div>
        </div>
        <div className="vc-code-editor">
          <div className="vc-code-toolbar">
            <label className="vc-sr" htmlFor="code-language">{t("code.language")}</label>
            <select id="code-language" value={language} onChange={(event) => { setLanguage(event.target.value); if (source === problem.starter[language]) setSource(problem.starter[event.target.value]); }}>
              {session.languages.map((item) => <option key={item} value={item}>{t(`code.lang.${item}`, { defaultValue: item })}</option>)}
            </select>
            <span className={tooLarge ? "vc-error-text" : "vc-hint"}>{t("code.size", { used: byteLength(source), max: session.maxSourceBytes })}</span>
          </div>
          <label className="vc-sr" htmlFor="code-source">{t("code.editor")}</label>
          <textarea id="code-source" className="vc-code-input" spellCheck={false} autoCapitalize="off" autoCorrect="off" value={source} onChange={(event) => setSource(event.target.value)} onKeyDown={onKeyDown} rows={16} />
          {job && (
            <div className="vc-job" role="status" aria-live="polite">
              <StatusPill status={job.status}>{t(`code.status.${job.status}`)}</StatusPill>
              {job.status === "queued" && <button type="button" className="vc-link-btn" onClick={cancel}>{t("code.cancel")}</button>}
              {job.result?.sampleResults && (
                <ul>
                  {job.result.sampleResults.map((row, index) => (
                    <li key={index}>
                      {row.passed ? "✓" : "✗"} {row.input} → {row.expected}
                      {row.actual !== undefined && (
                        <>
                          <br />
                          <small>{t("code.actualOutput")}: <code>{row.actual || t("code.noOutput")}</code></small>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {job.result?.diagnostic && <pre className="vc-run-diagnostic">{job.result.diagnostic}</pre>}
              {job.result?.passedCount !== undefined && <p>{t("code.testsResult", { passed: job.result.passedCount, total: job.result.totalCount })}</p>}
              {job.status === "timed_out" && <p>{t("code.timedOut", { seconds: job.limits.timeSeconds })}</p>}
              {job.status === "unavailable" && <p>{t("code.unavailable")}</p>}
              {final && job.kind === "submit" && ["passed", "failed"].includes(job.status) && !explanation && <Button variant="ghost" pending={pending === "explain"} onClick={explain}>{t("code.explain")}</Button>}
              {explanation && <div className="vc-feedback"><p>{explanation.explanation}</p><p className="vc-hint">{explanation.complexity}</p></div>}
            </div>
          )}
          <div className="vc-code-actions">
            <span>{t("code.limits", { seconds: session.limits.timeSeconds, memory: Math.round(session.limits.memoryLimitKb / 1024) })}{session.limits.network === false ? ` · ${t("code.noNetwork")}` : ""}</span>
            <Button variant="secondary" pending={pending === "run"} disabled={tooLarge || (job && !final)} onClick={() => runJob("run")}>{t("code.run")}</Button>
            <Button pending={pending === "submit"} disabled={tooLarge || (job && !final)} onClick={() => runJob("submit")}>{t("code.submit")}</Button>
          </div>
        </div>
      </div>
      <Dialog open={solutionConfirm} title={t("code.solutionTitle")} onClose={() => setSolutionConfirm(false)}
        footer={<><Button variant="ghost" onClick={() => setSolutionConfirm(false)}>{t("common.cancel")}</Button><Button pending={pending === "hint"} onClick={() => hint(session.maxHintLevel + 1, true)}>{t("code.showSolution")}</Button></>}>
        <p>{t("code.solutionBody")}</p>
      </Dialog>
    </div>
  );
}
VIEWS.code = CodeView;

// ---------------------------------------------------------------- conversation
const RUBRIC = ["correctness", "completeness", "clarity", "depth"];

function TurnReply({ turn, mode }) {
  const { t } = useTranslation();
  const reply = turn.reply;
  if (turn.kind === "escalation") {
    return (
      <div className="vc-escalation" role="alert">
        <LifeBuoy size={18} aria-hidden="true" />
        <div><p>{reply.message}</p><ul>{reply.helplines.map((line) => <li key={line.number}>{line.name}: <a href={`tel:${line.number}`}>{line.number}</a></li>)}</ul></div>
      </div>
    );
  }
  if (turn.kind === "blocked") return <p>{t("conversation.blocked")}</p>;
  if (turn.kind === "redirect") return <p>{reply.message}</p>;
  if (mode === "technical_interview") {
    return (
      <>
        <dl className="vc-rubric">{RUBRIC.map((key) => <div key={key}><dt>{t(`conversation.rubric.${key}`)}</dt><dd>{t("conversation.score", { value: reply.scores[key] })}</dd></div>)}</dl>
        <p>{reply.feedback}</p>
        {reply.uncertain && <p className="vc-hint">{t("conversation.uncertain")}</p>}
        {reply.follow_up && <p><strong>{t("conversation.followUp")}</strong> {reply.follow_up}</p>}
        {reply.next_question && <p><strong>{t("conversation.nextQuestion")}</strong> {reply.next_question}</p>}
      </>
    );
  }
  if (mode === "role_play") {
    return (
      <>
        <p>{reply.reply}</p>
        {reply.corrections?.length > 0 && <ul className="vc-corrections" aria-label={t("conversation.corrections")}>{reply.corrections.map((item, index) => <li key={index}><s>{item.original}</s> → <strong>{item.better}</strong></li>)}</ul>}
        <p className="vc-hint">{reply.encouragement}</p>
      </>
    );
  }
  return <p>{reply.reply}</p>;
}

function ConversationView({ session }) {
  const { t, i18n } = useTranslation();
  const { manifest } = useSession();
  const label = useLabel();
  const online = useOnline();
  const [convo, setConvo] = useState(session);
  const [text, setText] = useState("");
  const [pendingTurn, setPendingTurn] = useState(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [report, setReport] = useState(session.report);
  const [ending, setEnding] = useState(false);
  const listRef = useRef(null);
  const max = POLICY_BOUNDS.MAX_CONVERSATION_CHARS;

  useUnsavedDraft(text.trim().length > 0 || Boolean(pendingTurn), `conversation:${session.id}`);
  useEffect(() => { listRef.current?.lastElementChild?.scrollIntoView?.({ block: "nearest" }); }, [convo.turns.length]);

  const send = async (event) => {
    event?.preventDefault();
    if (sending) return;
    // On retry, reuse the same clientTurnId and text so the server never duplicates the turn.
    const turn = pendingTurn ?? { clientTurnId: uuid(), text: text.trim() };
    if (!turn.text) return;
    setPendingTurn(turn);
    setSending(true);
    setError(null);
    try {
      const { data } = await api.post(`activities/conversation/${session.id}/turn`, { text: turn.text, clientTurnId: turn.clientTurnId, preferredLanguage: i18n.language });
      setConvo(data.conversation);
      setPendingTurn(null);
      setText("");
    } catch (caught) {
      setError(caught);
      if (caught.code === "RATE_LIMITED") setConvo((current) => ({ ...current, status: "limit_reached", remainingTurns: 0 }));
    } finally { setSending(false); }
  };
  const end = async () => {
    setEnding(true);
    try {
      const { data } = await api.post(`activities/conversation/${session.id}/end`, {});
      trackProductEvent("activity_completed", { activityType: "conversation" });
      setReport(data);
    } catch (caught) { setError(caught); } finally { setEnding(false); }
  };

  const canSend = convo.status === "open" && convo.remainingTurns > 0 && !report;
  return (
    <div className="vc-page">
      <ActivityHeader session={session}><span className="vc-pill">{t("conversation.remaining", { remaining: convo.remainingTurns, max: convo.maxTurns })}</span></ActivityHeader>
      <p className="vc-subtitle">{pickText(convo.scenario.title, i18n.language, manifest?.defaultLanguage)}{convo.scenario.level ? ` · ${convo.scenario.level}` : ""}</p>
      <div className="vc-coach-workspace vc-convo">
        <p className="vc-coach-demo-note">{t(usingMockApi ? "conversation.aiNote" : "conversation.aiNoteLive")}</p>
        <div className="vc-coach-dialog" aria-live="polite" ref={listRef}>
          <div className="vc-coach-message"><span>{label("conversation_name", t("activity.type.conversation"))}</span><p>{convo.opening}</p></div>
          {convo.turns.map((turn) => (
            <div key={turn.turnNo}>
              <div className="vc-coach-message vc-me"><span>{t("conversation.you")}</span><p>{turn.learnerText}</p></div>
              <div className={`vc-coach-message ${turn.kind !== "reply" ? "vc-msg-system" : ""}`}><span>{t(`conversation.kind.${turn.kind}`)}</span><TurnReply turn={turn} mode={convo.mode} /></div>
            </div>
          ))}
          {pendingTurn && <div className="vc-coach-message vc-me vc-pending"><span>{t("conversation.you")}</span><p>{pendingTurn.text}</p><em>{sending ? t("conversation.sending") : t("conversation.notSent")}</em></div>}
        </div>
        <ErrorBanner error={error} onRetry={pendingTurn ? send : undefined} onDismiss={() => setError(null)} />
        {error?.code === "AI_UNAVAILABLE" && <p className="vc-hint vc-pad">{t("conversation.aiFallback")}</p>}
        {convo.status === "blocked" && <Notice tone="warn">{t("conversation.blockedSession")}</Notice>}
        {convo.status === "limit_reached" && !report && <Notice>{t("conversation.limitReached")}</Notice>}
        {canSend && !pendingTurn && (
          <form className="vc-coach-input vc-convo-input" onSubmit={send}>
            <label className="vc-sr" htmlFor="turn-text">{t("conversation.inputLabel")}</label>
            <textarea id="turn-text" value={text} maxLength={max} rows={2} onChange={(event) => setText(event.target.value)} placeholder={t("conversation.placeholder")} aria-describedby="turn-count" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) send(event); }} />
            <button type="submit" className="vc-btn vc-btn-primary vc-send" aria-label={t("conversation.send")} disabled={sending || !text.trim() || !online}><Send size={17} aria-hidden="true" /></button>
            <span id="turn-count" className="vc-counter">{t("common.charCount", { count: [...text].length, max })}</span>
          </form>
        )}
        <div className="vc-pad vc-form-actions">
          {!report && <Button variant="secondary" pending={ending} disabled={sending} onClick={end}>{t("conversation.end")}</Button>}
        </div>
      </div>
      {report && (
        <Card kicker={t("conversation.reportKicker")} title={t("conversation.reportTitle")}>
          {report.mode === "technical_interview" && (
            <>
              <dl className="vc-rubric">{RUBRIC.map((key) => <div key={key}><dt>{t(`conversation.rubric.${key}`)}</dt><dd>{t("conversation.score", { value: report.averages[key] })}</dd></div>)}</dl>
              {report.strengths.length > 0 && <p><strong>{t("conversation.strengths")}</strong> {report.strengths.map((key) => t(`conversation.rubric.${key}`)).join(", ")}</p>}
              {report.gaps.length > 0 && <p><strong>{t("conversation.gaps")}</strong> {report.gaps.map((key) => t(`conversation.rubric.${key}`)).join(", ")}</p>}
              {report.revisionTopics.length > 0 && <><p><strong>{t("conversation.revise")}</strong></p><ul className="vc-list">{report.revisionTopics.map((item) => <li key={item}>{item}</li>)}</ul></>}
              <p className="vc-hint">{t("conversation.rubricNote")}</p>
            </>
          )}
          {report.mode === "role_play" && (
            <>
              <p>{t("conversation.roleplayDone", { turns: report.turns })}</p>
              {report.corrections.length > 0 && <ul className="vc-corrections">{report.corrections.map((item, index) => <li key={index}><s>{item.original}</s> → <strong>{item.better}</strong></li>)}</ul>}
            </>
          )}
          {report.mode === "subject_tutor" && <p>{t("conversation.tutorDone")}</p>}
          <div className="vc-form-actions"><Link className="vc-btn vc-btn-primary" to="/app/plan">{t("activity.backToPlan")}</Link></div>
        </Card>
      )}
    </div>
  );
}
VIEWS.conversation = ConversationView;

// ---------------------------------------------------------------- speaking
function useSpeechRecognition() {
  const Recognition = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
  return Recognition ?? null;
}

function SpeakingView({ session }) {
  const { t } = useTranslation();
  const Recognition = useSpeechRecognition();
  const [mode, setMode] = useState(session.inputMode === "text" || !Recognition ? "text" : "voice");
  const [view, setView] = useState(session);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [transcript, setTranscript] = useState("");
  const [typed, setTyped] = useState("");
  const [feedback, setFeedback] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const recognitionRef = useRef(null);
  const timerRef = useRef(null);
  const cap = view.maxSecondsPerAttempt;

  const stop = useCallback((discard = false) => {
    clearInterval(timerRef.current);
    recognitionRef.current?.stop?.();
    setRecording(false);
    if (discard) { setTranscript(""); setElapsed(0); } // abandoned audio is never sent anywhere
  }, []);
  useEffect(() => () => stop(true), [stop]);

  const record = () => {
    if (cap <= 0) return;
    setError(null);
    setTranscript("");
    setElapsed(0);
    const recognition = new Recognition();
    recognition.lang = "en-IN";
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.onresult = (event) => setTranscript(Array.from(event.results).map((result) => result[0].transcript).join(" "));
    recognition.onerror = (event) => { stop(true); if (event.error === "not-allowed" || event.error === "service-not-allowed") { setMode("text"); setError({ code: "MIC_DENIED" }); } };
    recognitionRef.current = recognition;
    recognition.start();
    setRecording(true);
    const started = Date.now();
    // The seconds cap is enforced before and during recording (contract §4 Voice).
    timerRef.current = setInterval(() => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      setElapsed(seconds);
      if (seconds >= cap) stop();
    }, 250);
  };

  const submit = async () => {
    const isVoice = mode === "voice";
    const text = isVoice ? transcript : typed;
    if (!text.trim()) return;
    setPending(true);
    setError(null);
    try {
      const { data } = await api.post(`activities/speaking/${session.id}/attempt`, { transcript: text.trim(), durationSeconds: isVoice ? Math.min(elapsed, cap) : 0, inputMode: mode });
      setFeedback(data.feedback);
      setView((current) => ({ ...current, remainingSecondsToday: data.remainingSecondsToday, maxSecondsPerAttempt: Math.min(current.maxSecondsPerAttempt, data.remainingSecondsToday) }));
      setTranscript("");
      setTyped("");
    } catch (caught) { setError(caught); } finally { setPending(false); }
  };
  const finish = async () => {
    setPending(true);
    try { await api.post(`activities/speaking/${session.id}/complete`, {}); trackProductEvent("activity_completed", { activityType: "speaking" }); setDone(true); } catch (caught) { setError(caught); } finally { setPending(false); }
  };
  if (done) return <div className="vc-page"><ActivityHeader session={session} /><Finished title={t("speaking.doneTitle")} /></div>;
  return (
    <div className="vc-page">
      <ActivityHeader session={session} />
      <Notice>{t("speaking.privacy")}</Notice>
      {error?.code === "MIC_DENIED" ? <Notice tone="warn">{t("speaking.micDenied")}</Notice> : <ErrorBanner error={error} onDismiss={() => setError(null)} />}
      <Card kicker={t("speaking.sayThis")} title={view.prompt.text}>
        <p className="vc-hint">{t("speaking.keyWords", { words: view.prompt.keyWords.join(", ") })}</p>
        <p className="vc-usage-line">{t("speaking.remaining", { seconds: view.remainingSecondsToday, cap })}</p>
        {mode === "voice" ? (
          <div className="vc-record">
            {!recording ? <Button onClick={record} disabled={cap <= 0}><Mic size={15} aria-hidden="true" /> {t("speaking.record", { seconds: cap })}</Button>
              : <Button variant="secondary" onClick={() => stop()}><Square size={14} aria-hidden="true" /> {t("speaking.stop")}</Button>}
            {recording && <span role="timer" aria-live="off">{t("speaking.elapsed", { elapsed, cap })}</span>}
            {recording && <button type="button" className="vc-link-btn" onClick={() => stop(true)}>{t("speaking.discard")}</button>}
            {transcript && <p className="vc-transcript"><strong>{t("speaking.heard")}</strong> {transcript}</p>}
            <button type="button" className="vc-link-btn" onClick={() => { stop(true); setMode("text"); }}>{t("speaking.useText")}</button>
          </div>
        ) : (
          <Field label={t("speaking.typeLabel")} hint={!Recognition ? t("speaking.noRecognition") : null}>
            {(aria) => <textarea {...aria} rows={2} maxLength={500} value={typed} onChange={(event) => setTyped(event.target.value)} />}
          </Field>
        )}
        <div className="vc-form-actions">
          <Button pending={pending} disabled={recording || !(mode === "voice" ? transcript : typed).trim()} onClick={submit}>{t("speaking.check")}</Button>
          <Button variant="ghost" disabled={pending || recording} onClick={finish}>{t("activity.finish")}</Button>
        </div>
        {feedback && (
          <div className="vc-feedback vc-feedback-good" role="status">
            <strong>{t(`speaking.clarity.${feedback.clarity}`)}</strong>
            {feedback.keyWordsFound.length > 0 && <p>{t("speaking.found", { words: feedback.keyWordsFound.join(", ") })}</p>}
            <p>{feedback.tip}</p>
          </div>
        )}
      </Card>
    </div>
  );
}
VIEWS.speaking = SpeakingView;

// ---------------------------------------------------------------- reflection
function ReflectionView({ session }) {
  const { t } = useTranslation();
  const [confidence, setConfidence] = useState(session.answers?.confidence ?? null);
  const [wentWell, setWentWell] = useState("");
  const [saved, setSaved] = useState(Boolean(session.answers));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const submit = async () => {
    setPending(true);
    try { await api.post(`activities/reflection/${session.id}/submit`, { confidence, wentWell: wentWell.trim() || null }); setSaved(true); } catch (caught) { setError(caught); } finally { setPending(false); }
  };
  if (saved) return <div className="vc-page"><ActivityHeader session={session} /><Finished title={t("reflection.thanks")} /></div>;
  return (
    <div className="vc-page">
      <ActivityHeader session={session} />
      <ErrorBanner error={error} onRetry={submit} />
      <Card>
        <fieldset className="vc-scale">
          <legend>{t("reflection.confidenceQuestion")}</legend>
          {[1, 2, 3, 4, 5].map((value) => <label key={value} className={confidence === value ? "selected" : ""}><input type="radio" name="confidence" checked={confidence === value} onChange={() => setConfidence(value)} /><span>{value}</span><small>{t(`reflection.scale.${value}`)}</small></label>)}
        </fieldset>
        <Field label={t("reflection.wentWell")} optional counter={t("common.charCount", { count: wentWell.length, max: 500 })}>
          {(aria) => <textarea {...aria} rows={3} maxLength={500} value={wentWell} onChange={(event) => setWentWell(event.target.value)} />}
        </Field>
        <p className="vc-hint">{t("reflection.private")}</p>
        <div className="vc-form-actions"><Button pending={pending} disabled={!confidence} onClick={submit}>{t("common.save")}</Button></div>
      </Card>
    </div>
  );
}
VIEWS.reflection = ReflectionView;
