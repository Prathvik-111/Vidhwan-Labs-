import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Check, CircleDashed, Info, Play, SkipForward } from "lucide-react";
import { api } from "../../services/apiClient.js";
import { trackProductEvent } from "../../services/observability.js";
import { useSession } from "../state/session.jsx";
import { pickText } from "../i18n.js";
import { Button, ConfidenceBadge, Dialog, ErrorBanner, StatusPill } from "./ui.jsx";
import { formatDate } from "../../shared/date.js";

export function useTopicName() {
  const { manifest } = useSession();
  const { i18n } = useTranslation();
  return (code) => {
    const node = manifest?.taxonomy.find((item) => item.code === code);
    return node ? pickText(node.translations, i18n.language, manifest.defaultLanguage) : code ?? "";
  };
}

export function useLabel() {
  const { manifest } = useSession();
  const { i18n } = useTranslation();
  return (key, fallback) => manifest?.labels?.[i18n.language]?.[key] ?? manifest?.labels?.[manifest.defaultLanguage]?.[key] ?? manifest?.labels?.en?.[key] ?? fallback;
}

export function reasonText(t, topicName, reason) {
  if (!reason) return "";
  return t(`plan.reason.${reason.code}`, { topic: topicName(reason.node), mastery: reason.mastery });
}

/** Start an activity and open it. Voice-consent absence falls back to text mode (contract §4 Voice). */
export function useStartActivity() {
  const { activePackId } = useSession();
  const navigate = useNavigate();
  return async ({ type, planItemId, nodeCode, scenarioId, problemId, lessonId, promptId }) => {
    const body = { packId: activePackId, planItemId, nodeCode, scenarioId, problemId, lessonId, promptId };
    let response;
    try {
      response = await api.post(`activities/${type}/start`, body);
    } catch (error) {
      if (type === "speaking" && error.code === "CONSENT_REQUIRED" && error.details?.type === "voice") response = await api.post(`activities/${type}/start`, { ...body, inputMode: "text" });
      else throw error;
    }
    trackProductEvent("activity_started", { activityType: type, packId: activePackId });
    navigate(`/app/activity/${type}/${response.data.id}`);
    return response.data;
  };
}

export function PlanList({ plan, onChanged, compact = false }) {
  const { t } = useTranslation();
  const topicName = useTopicName();
  const start = useStartActivity();
  const [pendingId, setPendingId] = useState(null);
  const [error, setError] = useState(null);
  const [skipItem, setSkipItem] = useState(null);

  const act = async (item, fn) => {
    if (pendingId) return;
    setPendingId(item.id);
    setError(null);
    try { await fn(); } catch (caught) {
      setError(caught);
      if (caught.code === "CONFLICT" || caught.code === "INVALID_STATE_TRANSITION") onChanged?.();
    } finally { setPendingId(null); }
  };
  const skip = (item) => act(item, async () => {
    await api.patch(`plan-items/${item.id}`, { status: "skipped", expectedVersion: item.version });
    setSkipItem(null);
    onChanged?.();
  });

  if (!plan) return null;
  return (
    <div className={`vc-plan ${compact ? "vc-plan-compact" : ""}`}>
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      <ul className="vc-daily-list">
        {plan.items.map((item) => {
          const terminal = ["completed", "skipped", "failed", "superseded"].includes(item.status);
          const busy = pendingId === item.id;
          return (
            <li key={item.id} className={`vc-daily-item vc-plan-item ${item.status === "completed" ? "daily-item-done" : ""}`}>
              <span className="vc-daily-check" aria-hidden="true">{item.status === "completed" ? <Check size={14} /> : item.status === "in_progress" ? <CircleDashed size={12} color="#159c87" /> : <span />}</span>
              <div>
                <h3>{t(`activity.type.${item.activityType}`)} · {topicName(item.nodeCode)}</h3>
                <p>{t("common.minutes", { count: item.minutes })}</p>
                <small>{reasonText(t, topicName, item.reason)}</small>
              </div>
              <div className="vc-plan-actions">
                {terminal ? <StatusPill status={item.status}>{t(`plan.status.${item.status}`)}</StatusPill> : (
                  <>
                    <Button variant="primary" pending={busy} disabled={Boolean(pendingId)} onClick={() => act(item, () => start({ type: item.activityType, planItemId: item.id }))} aria-label={t("plan.startItem", { name: topicName(item.nodeCode) })}>
                      <Play size={13} aria-hidden="true" /> {item.status === "in_progress" ? t("plan.continue") : t("plan.start")}
                    </Button>
                    <button type="button" className="vc-icon-btn" disabled={Boolean(pendingId)} onClick={() => setSkipItem(item)} aria-label={t("plan.skipItem", { name: topicName(item.nodeCode) })} title={t("plan.skip")}><SkipForward size={15} /></button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <Dialog open={Boolean(skipItem)} title={t("plan.skipTitle")} onClose={() => setSkipItem(null)}
        footer={<><Button variant="ghost" onClick={() => setSkipItem(null)}>{t("common.cancel")}</Button><Button pending={pendingId === skipItem?.id} onClick={() => skip(skipItem)}>{t("plan.skip")}</Button></>}>
        <p>{t("plan.skipBody")}</p>
      </Dialog>
    </div>
  );
}

export function MasteryRing({ value, label, sub }) {
  return (
    <div className="vc-mastery-wrap">
      <div className="vc-mastery-ring" style={{ "--progress": `${Math.round(value ?? 0)}%` }}><div><strong>{sub ?? `${Math.round(value ?? 0)}%`}</strong></div></div>
      {label && <span className="vc-mastery-label">{label}</span>}
    </div>
  );
}

/** Scores always come with formula/explanation and a confidence badge (contract §4 Dashboards). */
export function ReadinessSummary({ progress }) {
  const { t } = useTranslation();
  const label = useLabel();
  const topicName = useTopicName();
  const [open, setOpen] = useState(false);
  const { readiness, formula } = progress;
  const isLevel = readiness.method === "level_progress";
  return (
    <>
      <div className="vc-card-head">
        <div><span>{label("score_name", t("progress.score"))}</span><h2>{isLevel ? t("progress.levelTitle", { level: readiness.level }) : t("progress.overview")}</h2></div>
        <ConfidenceBadge confidence={readiness.confidence} />
      </div>
      <div className="vc-readiness-content">
        <MasteryRing value={isLevel ? readiness.progressInLevel : readiness.score} sub={isLevel ? readiness.level : undefined} label={isLevel ? t("progress.inLevel", { value: readiness.progressInLevel }) : label("score_name", t("progress.score"))} />
        <div>
          <strong>{t(isLevel ? "progress.levelLead" : "progress.indicatorLead")}</strong>
          <p>{t("progress.indicatorNote")}</p>
          {readiness.confidence === "low" && <p className="vc-low-confidence"><Info size={12} aria-hidden="true" /> {t("progress.lowConfidence")}</p>}
          <div className="vc-readiness-tags">
            {(progress.weak ?? []).slice(0, 3).map((entry) => <span key={entry.node}>{topicName(entry.node)} {Math.round(entry.value)}%</span>)}
          </div>
          <button type="button" className="vc-link-btn" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{t("progress.howCalculated")}</button>
        </div>
      </div>
      {open && (
        <div className="vc-formula" id="formula">
          <p>{t("progress.formulaMastery", { halfLife: formula.halfLifeDays })}</p>
          <p>{t("progress.formulaConfidence", { medium: formula.minAttemptsMedium, high: formula.minAttemptsHigh })}</p>
          {formula.weights && <p>{t("progress.formulaWeights", { weights: Object.entries(formula.weights).map(([key, weight]) => `${key === "consistency" ? t("progress.consistency") : topicName(key)} ${Math.round(weight * 100)}%`).join(" · ") })}</p>}
          {isLevel && <p>{t("progress.formulaLevel")}</p>}
          <p className="vc-hint">{t("progress.formulaVersion", { version: formula.version })}</p>
        </div>
      )}
    </>
  );
}

export function ActivityCalendar({ calendar }) {
  const { t, i18n } = useTranslation();
  const weeks = [];
  for (let index = 0; index < calendar.length; index += 7) weeks.push(calendar.slice(index, index + 7));
  const level = (count) => (count === 0 ? 0 : count < 3 ? 1 : count < 6 ? 2 : count < 9 ? 3 : 4);
  const total = calendar.reduce((sum, day) => sum + day.count, 0);
  return (
    <div className="vc-activity-graph-panel">
      <div className="vc-activity-heading"><div><span>{t("dashboard.activityKicker")}</span><strong>{t("dashboard.activityTitle")}</strong></div><p><strong>{total}</strong> {t("dashboard.activityCount")}</p></div>
      <div className="vc-activity-scroll"><div className="vc-activity-grid-wrap"><div className="vc-activity-grid-layout">
        <div className="vc-activity-grid" role="img" aria-label={t("dashboard.activityAria", { total })}>
          {weeks.map((week, weekIndex) => (
            <div className="vc-activity-week" key={weekIndex}>
              {week.map((day) => <span key={day.date} className={`vc-activity-cell activity-level-${level(day.count)}`} title={`${formatDate(day.date, i18n.language, { month: "short", day: "numeric" })}: ${day.count}`} />)}
            </div>
          ))}
        </div>
      </div></div></div>
      <div className="vc-activity-legend"><span>{t("dashboard.less")}</span>{[0, 1, 2, 3, 4].map((value) => <i key={value} className={`activity-level-${value}`} />)}<span>{t("dashboard.more")}</span></div>
    </div>
  );
}
