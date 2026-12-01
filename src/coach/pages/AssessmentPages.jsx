import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CloudOff, Timer } from "lucide-react";
import { api } from "../../services/apiClient.js";
import { trackProductEvent } from "../../services/observability.js";
import { uuid } from "../../shared/validation.js";
import { useSession, useUnsavedDraft } from "../state/session.jsx";
import { useApiQuery, useDocumentTitle, useOnline } from "../state/hooks.js";
import { useTopicName } from "../components/learner.jsx";
import { Button, Card, Dialog, EmptyState, ErrorBanner, Notice, PageHeader, ProgressBar, Skeleton, StatusPill } from "../components/ui.jsx";
import { PageError } from "../components/Guards.jsx";
import { formatDate, formatDateTime } from "../../shared/date.js";

export function AssessmentListPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.assessments"));
  const { activePackId, manifest } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const list = useApiQuery(`assessments:${activePackId}`, "assessments", { query: { packId: activePackId } });
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);
  const retake = list.meta?.retake;
  const active = list.data?.find((item) => item.status === "in_progress");

  const start = async () => {
    setPending(true);
    setError(null);
    try {
      const { data } = await api.post("assessments", { packId: activePackId, templateId: manifest.assessment.templateId, clientTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
      trackProductEvent("assessment_started", { packId: activePackId });
      navigate(`/app/assessment/${data.id}`);
    } catch (caught) {
      if (caught.code === "CONFLICT" && caught.details?.attemptId) navigate(`/app/assessment/${caught.details.attemptId}`);
      else setError(caught);
    } finally { setPending(false); }
  };

  return (
    <div className="vc-page">
      <PageHeader kicker={t("assessment.kicker")} title={t("assessment.title")} />
      <p className="vc-subtitle">{t("assessment.subtitle")}</p>
      <ErrorBanner error={error ?? list.error} onDismiss={() => setError(null)} />
      {error?.details?.reason === "retake_too_soon" && <Notice>{t("assessment.retakeAt", { date: formatDate(error.details.availableAt, i18n.language) })}</Notice>}
      <Card kicker={manifest?.assessment.timed ? t("assessment.timed", { minutes: manifest.assessment.durationMinutes }) : t("assessment.untimed")} title={active ? t("assessment.resumeTitle") : params.get("start") ? t("assessment.firstTitle") : t("assessment.startTitle")}>
        <p>{t("assessment.startBody")}</p>
        {retake && <p className="vc-hint">{t("assessment.retakeInfo", { used: retake.attemptsUsed, max: retake.maxAttempts })}{retake.availableAt ? ` · ${t("assessment.retakeAt", { date: formatDate(retake.availableAt, i18n.language) })}` : ""}</p>}
        <div className="vc-form-actions">
          {active ? <Link className="vc-btn vc-btn-primary" to={`/app/assessment/${active.id}`}>{t("assessment.resume")}</Link>
            : <Button pending={pending} disabled={!manifest || Boolean(retake?.availableAt) || (retake && retake.attemptsUsed >= retake.maxAttempts)} onClick={start}>{t("assessment.start")}</Button>}
          {params.get("start") && !active && <Link className="vc-btn vc-btn-ghost" to="/app/plan">{t("assessment.skipForNow")}</Link>}
        </div>
      </Card>
      <Card title={t("assessment.history")}>
        {!list.data ? <Skeleton lines={3} /> : list.data.length === 0 ? <EmptyState title={t("assessment.noneYet")} /> : (
          <ul className="vc-list">
            {list.data.map((item) => (
              <li key={item.id} className="vc-list-row">
                <Link to={`/app/assessment/${item.id}`}>{formatDateTime(item.startedAt, i18n.language)}</Link>
                <StatusPill status={item.status}>{t(`assessment.status.${item.status}`)}</StatusPill>
                {item.overallPercent !== null && <strong>{item.overallPercent}%</strong>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

const draftKey = (id) => `vidhwan-assessment-draft-${id}`;
function readDraft(id) { try { return JSON.parse(sessionStorage.getItem(draftKey(id)) ?? "{}"); } catch { return {}; } }
function writeDraft(id, value) { try { sessionStorage.setItem(draftKey(id), JSON.stringify(value)); } catch { /* storage unavailable */ } }
function clearDraft(id) { try { sessionStorage.removeItem(draftKey(id)); } catch { /* ignore */ } }

function useClockOffset(serverTime) {
  return useMemo(() => (serverTime ? new Date(serverTime).getTime() - Date.now() : 0), [serverTime]);
}

function AccessibleTimer({ expiresAt, offset, onExpire }) {
  const { t } = useTranslation();
  const [left, setLeft] = useState(() => Math.max(0, Math.floor((new Date(expiresAt).getTime() - (Date.now() + offset)) / 1000)));
  const [announcement, setAnnouncement] = useState("");
  const expired = useRef(false);
  useEffect(() => {
    const timer = setInterval(() => {
      const seconds = Math.max(0, Math.floor((new Date(expiresAt).getTime() - (Date.now() + offset)) / 1000));
      setLeft(seconds);
      if (seconds === 300 || seconds === 60) setAnnouncement(t("assessment.timeAnnounce", { minutes: seconds / 60 }));
      if (seconds === 0 && !expired.current) { expired.current = true; onExpire(); }
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt, offset, onExpire, t]);
  const minutes = Math.floor(left / 60);
  const seconds = String(left % 60).padStart(2, "0");
  return (
    <div className={`vc-timer ${left <= 60 ? "vc-timer-low" : ""}`}>
      <Timer size={15} aria-hidden="true" />
      <span role="timer" aria-label={t("assessment.timeLeftAria", { minutes, seconds: left % 60 })}>{minutes}:{seconds}</span>
      <span className="vc-sr" aria-live="polite">{announcement}</span>
    </div>
  );
}

export function AssessmentPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  useDocumentTitle(t("assessment.title"));
  const query = useApiQuery(`assessment:${id}`, `assessments/${id}`);
  if (query.error) return <PageError error={query.error} onRetry={query.refetch} />;
  if (!query.data) return <div className="vc-page"><Skeleton lines={6} /></div>;
  if (query.data.status !== "in_progress") return <AssessmentResult attempt={query.data} />;
  return <AssessmentRunner attempt={query.data} onClosed={query.refetch} />;
}

function AssessmentRunner({ attempt, onClosed }) {
  const { t, i18n } = useTranslation();
  const online = useOnline();
  const topicName = useTopicName();
  const offset = useClockOffset(attempt.serverTime);
  const [index, setIndex] = useState(() => Math.max(0, attempt.items.findIndex((item) => !attempt.answers[item.itemId])));
  const [answers, setAnswers] = useState(() => {
    const local = readDraft(attempt.id);
    const merged = Object.fromEntries(Object.entries(attempt.answers).map(([itemId, value]) => [itemId, value.answer]));
    for (const [itemId, entry] of Object.entries(local.unsynced ?? {})) merged[itemId] = entry.answer;
    return merged;
  });
  const [unsynced, setUnsynced] = useState(() => readDraft(attempt.id).unsynced ?? {});
  const [saveState, setSaveState] = useState("idle");
  const [error, setError] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [missing, setMissing] = useState([]);
  const sequence = useRef(Math.max(attempt.lastSequence, readDraft(attempt.id).lastSequence ?? 0));
  const submitKey = useRef(readDraft(attempt.id).submitKey ?? `submit-${uuid()}`);
  const flushing = useRef(null);

  useUnsavedDraft(Object.keys(unsynced).length > 0, `assessment:${attempt.id}`);

  const persistLocal = useCallback((nextUnsynced) => writeDraft(attempt.id, { unsynced: nextUnsynced, lastSequence: sequence.current, submitKey: submitKey.current }), [attempt.id]);

  // Single in-flight flush that keeps draining the local queue (answers chosen while a save
  // is running are picked up on the next pass). Resolves true when everything is synced.
  const flush = useCallback(() => {
    if (flushing.current) return flushing.current;
    flushing.current = (async () => {
      setSaveState("saving");
      try {
        for (let pass = 0; pass < 50; pass += 1) {
          const entries = Object.entries(readDraft(attempt.id).unsynced ?? {}).sort((a, b) => a[1].clientSequence - b[1].clientSequence);
          if (!entries.length) break;
          for (const [itemId, entry] of entries) {
            try {
              await api.patch(`assessments/${attempt.id}/answers/${itemId}`, { answer: entry.answer, clientSequence: entry.clientSequence });
            } catch (caught) {
              if (caught.code === "ASSESSMENT_CLOSED") { clearDraft(attempt.id); onClosed(); return false; }
              if (caught.code !== "STALE_WRITE") throw caught; // stale: a newer write already exists server-side
            }
            const current = readDraft(attempt.id).unsynced ?? {};
            if (current[itemId]?.clientSequence === entry.clientSequence) delete current[itemId];
            persistLocal(current);
            setUnsynced({ ...current });
          }
        }
        const left = Object.keys(readDraft(attempt.id).unsynced ?? {}).length;
        setSaveState(left ? "unsynced" : "saved");
        return left === 0;
      } catch (caught) {
        setSaveState("unsynced");
        if (caught.code !== "NETWORK_ERROR") setError(caught);
        return false;
      } finally {
        flushing.current = null;
      }
    })();
    return flushing.current;
  }, [attempt.id, onClosed, persistLocal]);

  useEffect(() => { if (online && Object.keys(unsynced).length) flush(); }, [online]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (itemId, answer) => {
    setAnswers((current) => ({ ...current, [itemId]: answer }));
    setMissing((current) => current.filter((value) => value !== itemId));
    sequence.current += 1;
    const next = { ...(readDraft(attempt.id).unsynced ?? {}), [itemId]: { answer, clientSequence: sequence.current } };
    persistLocal(next);
    setUnsynced(next);
    if (online) flush(); else setSaveState("unsynced");
  };

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      let synced = await flush();
      if (!synced) synced = await flush(); // pick up anything queued during the previous pass
      if (!synced) throw Object.assign(new Error("unsynced"), { code: "NETWORK_ERROR" });
      await api.post(`assessments/${attempt.id}/submit`, {}, { idempotencyKey: submitKey.current });
      trackProductEvent("assessment_submitted", { packId: attempt.packId });
      clearDraft(attempt.id);
      setConfirm(false);
      onClosed();
    } catch (caught) {
      if (caught.code === "VALIDATION_ERROR" && caught.details?.unansweredItemIds) {
        setMissing(caught.details.unansweredItemIds);
        setIndex(attempt.items.findIndex((item) => caught.details.unansweredItemIds.includes(item.itemId)));
        setConfirm(false);
      } else if (caught.code === "ASSESSMENT_CLOSED") { clearDraft(attempt.id); onClosed(); }
      else setError(caught);
    } finally { setSubmitting(false); }
  };

  const item = attempt.items[index];
  const answeredCount = attempt.items.filter((entry) => answers[entry.itemId]).length;
  const unsyncedCount = Object.keys(unsynced).length;
  return (
    <div className="vc-page vc-assessment">
      <PageHeader kicker={t("assessment.kicker")} title={t("assessment.questionOf", { current: index + 1, total: attempt.items.length })}>
        {attempt.expiresAt && <AccessibleTimer expiresAt={attempt.expiresAt} offset={offset} onExpire={onClosed} />}
      </PageHeader>
      <ProgressBar value={(answeredCount / attempt.items.length) * 100} label={t("assessment.answeredOf", { count: answeredCount, total: attempt.items.length })} />
      <p className="vc-save-state" role="status" aria-live="polite">
        {unsyncedCount > 0 && !online ? <><CloudOff size={14} aria-hidden="true" /> {t("assessment.unsynced", { count: unsyncedCount })}</> : saveState === "saving" ? t("assessment.saving") : saveState === "saved" ? t("assessment.saved") : unsyncedCount ? t("assessment.unsynced", { count: unsyncedCount }) : ""}
      </p>
      <ErrorBanner error={error} onRetry={flush} onDismiss={() => setError(null)} />
      {missing.length > 0 && <Notice tone="warn">{t("assessment.unansweredNotice", { count: missing.length })}</Notice>}
      <Card kicker={topicName(item.node)} className={missing.includes(item.itemId) ? "vc-card-missing" : ""}>
        <fieldset className="vc-question">
          <legend>{item.stem}</legend>
          {item.stemHint?.[i18n.language] && <p className="vc-hint" lang={i18n.language}>{item.stemHint[i18n.language]}</p>}
          {item.options.map((option) => (
            <label key={option.id} className={`vc-option ${answers[item.itemId] === option.id ? "selected" : ""}`}>
              <input type="radio" name={item.itemId} value={option.id} checked={answers[item.itemId] === option.id} onChange={() => choose(item.itemId, option.id)} />
              <span>{option.text}</span>
            </label>
          ))}
        </fieldset>
        <div className="vc-form-actions">
          <Button variant="ghost" disabled={index === 0} onClick={() => setIndex(index - 1)}>{t("common.back")}</Button>
          {index < attempt.items.length - 1 ? <Button onClick={() => setIndex(index + 1)}>{t("common.next")}</Button> : <Button onClick={() => setConfirm(true)}>{t("assessment.review")}</Button>}
        </div>
      </Card>
      <nav className="vc-question-dots" aria-label={t("assessment.jump")}>
        {attempt.items.map((entry, position) => <button type="button" key={entry.itemId} className={`${position === index ? "current" : ""} ${answers[entry.itemId] ? "answered" : ""} ${missing.includes(entry.itemId) ? "missing" : ""}`} aria-current={position === index ? "step" : undefined} aria-label={t("assessment.jumpTo", { n: position + 1 })} onClick={() => setIndex(position)}>{position + 1}</button>)}
      </nav>
      <Dialog open={confirm} title={t("assessment.confirmTitle")} onClose={() => !submitting && setConfirm(false)}
        footer={<><Button variant="ghost" disabled={submitting} onClick={() => setConfirm(false)}>{t("common.cancel")}</Button><Button pending={submitting} onClick={submit}>{t("assessment.submit")}</Button></>}>
        <p>{t("assessment.confirmBody", { answered: answeredCount, total: attempt.items.length })}</p>
        {!online && <p className="vc-error-text">{t("assessment.offlineSubmit")}</p>}
      </Dialog>
    </div>
  );
}

function AssessmentResult({ attempt }) {
  const { t, i18n } = useTranslation();
  const topicName = useTopicName();
  const report = attempt.report;
  return (
    <div className="vc-page">
      <PageHeader kicker={t(`assessment.status.${attempt.status}`)} title={t("assessment.resultTitle")}>
        <Link className="vc-btn vc-btn-primary" to="/app/plan">{t("assessment.toPlan")}</Link>
      </PageHeader>
      <Notice>{t("assessment.readOnly")}</Notice>
      {report?.closedBy === "time_limit" && <Notice tone="warn">{t("assessment.closedByTime")}</Notice>}
      {!report ? <EmptyState title={t("assessment.noReport")} /> : (
        <div className="vc-stack">
          <Card kicker={t("assessment.overall")} title={t("assessment.evidence", { correct: report.overall.correct, total: report.overall.total })}>
            <ProgressBar value={report.overall.percent} label={t("assessment.overall")} />
            {report.comparison && <p className="vc-hint">{t("assessment.comparison", { previous: report.comparison.previousPercent, change: report.comparison.change > 0 ? `+${report.comparison.change}` : report.comparison.change })}</p>}
            <p className="vc-hint">{t("assessment.scoredBy")} · {t("progress.formulaVersion", { version: report.formulaVersion })} · {formatDateTime(attempt.submittedAt ?? attempt.expiresAt ?? attempt.startedAt, i18n.language)}</p>
          </Card>
          <div className="vc-two-col">
            <Card kicker={t("progress.strongKicker")} title={t("progress.strongTitle")}>{report.strong.length ? <ul className="vc-list">{report.strong.map((entry) => <li key={entry.node}>{topicName(entry.node)} — {t("assessment.evidence", { correct: entry.evidence.correct, total: entry.evidence.total })}</li>)}</ul> : <p className="vc-hint">{t("progress.noneYet")}</p>}</Card>
            <Card kicker={t("progress.weakKicker")} title={t("progress.weakTitle")}>{report.weak.length ? <ul className="vc-list">{report.weak.map((entry) => <li key={entry.node}>{topicName(entry.node)} — {t("assessment.evidence", { correct: entry.evidence.correct, total: entry.evidence.total })}</li>)}</ul> : <p className="vc-hint">{t("progress.noneYet")}</p>}</Card>
          </div>
          <Card title={t("assessment.byTopic")}>
            <div className="vc-table-wrap"><table className="vc-table"><thead><tr><th scope="col">{t("progress.topic")}</th><th scope="col">{t("assessment.correct")}</th></tr></thead>
              <tbody>{report.nodes.map((entry) => <tr key={entry.node}><th scope="row">{topicName(entry.node)}</th><td>{t("assessment.evidence", { correct: entry.correct, total: entry.total })}</td></tr>)}</tbody></table></div>
          </Card>
        </div>
      )}
    </div>
  );
}
