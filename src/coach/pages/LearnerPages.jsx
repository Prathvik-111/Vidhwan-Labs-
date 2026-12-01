import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { BrainCircuit, Check, MessageSquareText, Play, RotateCcw } from "lucide-react";
import { useSession } from "../state/session.jsx";
import { useApiQuery, useDocumentTitle } from "../state/hooks.js";
import { pickText } from "../i18n.js";
import { ActivityCalendar, PlanList, ReadinessSummary, useLabel, useStartActivity, useTopicName } from "../components/learner.jsx";
import { Button, Card, ConfidenceBadge, EmptyState, ErrorBanner, Notice, PageHeader, ProgressBar, Skeleton } from "../components/ui.jsx";
import { UsageMeter } from "../components/UsageMeter.jsx";
import { PageError } from "../components/Guards.jsx";

const BAR_COLORS = ["#159c87", "#2876b9", "#8b78df", "#d18b53"];

function usePlan(packId) {
  return useApiQuery(`plan:today:${packId}`, "plans/today", { query: { packId } });
}

export function HomePage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.overview"));
  const { user, activePackId, manifest } = useSession();
  const topicName = useTopicName();
  const label = useLabel();
  const plan = usePlan(activePackId);
  const progress = useApiQuery(`progress:${activePackId}`, "learners/me/progress", { query: { packId: activePackId } });
  const weakest = progress.data?.weak?.[0];
  const consistency = progress.data?.consistency;

  if (progress.error && [403, 404].includes(progress.error.status)) return <PageError error={progress.error} />;
  return (
    <div className="platform-dashboard">
      <div className="platform-welcome">
        <div><p>{new Date().toLocaleDateString(i18n.language, { weekday: "long", day: "numeric", month: "long" })} · {manifest ? pickText(manifest.displayName, i18n.language) : ""}</p><h1 tabIndex={-1} data-page-title>{t("dashboard.greeting", { name: user.displayName })} <span>{t("dashboard.subtitle")}</span></h1></div>
        <Link className="vc-btn vc-btn-primary" to="/app/plan"><Play size={15} fill="currentColor" aria-hidden="true" /> {t("dashboard.continue")}</Link>
      </div>
      <ErrorBanner error={progress.error ?? plan.error} onRetry={() => { progress.refetch(); plan.refetch(); }} />
      <div className="platform-overview-grid">
        <section className="platform-card readiness-card">{progress.data ? <ReadinessSummary progress={progress.data} /> : <Skeleton lines={4} />}</section>
        <section className="platform-card activity-card">{progress.data ? <ActivityCalendar calendar={progress.data.calendar} /> : <Skeleton lines={4} />}</section>
      </div>
      <div className="platform-content-grid">
        <section className="platform-card daily-card">
          <div className="platform-card-heading"><div><span>{t("dashboard.todayKicker")}</span><h2>{t("dashboard.todayTitle")}</h2></div><Link to="/app/plan">{t("common.viewAll")}</Link></div>
          {plan.data ? <><p className="vc-hint">{t("plan.totalOf", { total: plan.data.totalMinutes, daily: plan.data.dailyMinutes })}</p><PlanList plan={plan.data} onChanged={plan.refetch} compact /></> : plan.error?.code === "PLAN_CONFIGURATION_INVALID" ? <Notice tone="warn">{t("plan.configInvalid")}</Notice> : <Skeleton lines={3} />}
        </section>
        <section className="platform-card coach-card">
          <div className="coach-character"><BrainCircuit size={28} aria-hidden="true" /><span /><i /></div>
          <p>{t("dashboard.tipKicker")}</p>
          <h2>{t("dashboard.tipTitle")}</h2>
          <blockquote>{weakest ? t("dashboard.tipWeak", { topic: topicName(weakest.node) }) : t("dashboard.tipStart")}</blockquote>
          <Link to="/app/practice" className="vc-coach-link">{label("conversation_name", t("activity.type.conversation"))} <MessageSquareText size={14} aria-hidden="true" /></Link>
        </section>
      </div>
      <div className="platform-bottom-grid">
        <section className="platform-card skill-card">
          <div className="platform-card-heading"><div><span>{t("dashboard.masteryKicker")}</span><h2>{t("dashboard.masteryTitle")}</h2></div></div>
          {progress.data?.mastery.length ? [...progress.data.mastery].sort((a, b) => a.value - b.value).slice(0, 5).map((entry, index) => (
            <div className="mastery-row vc-mastery-row" key={entry.node}><span>{topicName(entry.node)}</span><div><i style={{ width: `${entry.value}%`, background: BAR_COLORS[index % BAR_COLORS.length] }} /></div><strong>{Math.round(entry.value)}%</strong><ConfidenceBadge confidence={entry.confidence} /></div>
          )) : <EmptyState title={t("dashboard.noMastery")}>{t("dashboard.noMasteryBody")}</EmptyState>}
          <p className="skill-explanation">{t("progress.indicatorNote")} <Link to="/app/progress#formula">{t("progress.howCalculated")}</Link></p>
        </section>
        <section className="platform-card recent-card">
          <div className="platform-card-heading"><div><span>{t("dashboard.recentKicker")}</span><h2>{t("dashboard.recentTitle")}</h2></div></div>
          {consistency && <p className="vc-gentle">{t(consistency.style === "off" ? "dashboard.consistencyNeutral" : "dashboard.consistency", { days: consistency.activeDaysLast7 })}</p>}
          {progress.data?.recent.length ? progress.data.recent.map((item) => (
            <div className="recent-row" key={item.id}><span className={item.status === "active" ? "recent-amber" : ""}>{item.status === "active" ? <RotateCcw size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}</span><div><strong>{t(`activity.type.${item.type}`)}{item.nodeCode ? ` · ${topicName(item.nodeCode)}` : ""}</strong><small>{new Date(item.createdAt).toLocaleDateString(i18n.language)}</small></div><em>{t(`activity.sessionStatus.${item.status}`, { defaultValue: item.status })}</em></div>
          )) : <p className="vc-hint">{t("dashboard.noRecent")}</p>}
        </section>
      </div>
    </div>
  );
}

export function PlanPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("nav.plan"));
  const { activePackId } = useSession();
  const plan = usePlan(activePackId);
  if (plan.error && [403, 404].includes(plan.error.status)) return <PageError error={plan.error} />;
  return (
    <div className="generic-platform">
      <PageHeader kicker={t("plan.kicker")} title={t("plan.title")}>
        <Link to="/app/settings#learning" className="vc-btn vc-btn-ghost">{t("plan.changeTime")}</Link>
      </PageHeader>
      <p className="generic-subtitle">{t("plan.subtitle")}</p>
      <ErrorBanner error={plan.error && plan.error.code !== "PLAN_CONFIGURATION_INVALID" ? plan.error : null} onRetry={plan.refetch} />
      {plan.error?.code === "PLAN_CONFIGURATION_INVALID" && <Notice tone="warn">{t("plan.configInvalid")}</Notice>}
      <Card kicker={plan.data ? new Date(`${plan.data.date}T12:00:00`).toLocaleDateString() : ""} title={plan.data ? t("plan.totalOf", { total: plan.data.totalMinutes, daily: plan.data.dailyMinutes }) : t("common.loading")}>
        {plan.data ? <PlanList plan={plan.data} onChanged={plan.refetch} /> : !plan.error && <Skeleton lines={4} />}
      </Card>
      <p className="vc-gentle">{t("plan.rescheduleNote")}</p>
    </div>
  );
}

export function PracticePage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.practice"));
  const { manifest } = useSession();
  const topicName = useTopicName();
  const label = useLabel();
  const start = useStartActivity();
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null);
  if (!manifest) return <div className="generic-platform"><Skeleton lines={6} /></div>;
  const available = new Set(manifest.contentAvailability);
  const enabled = new Set(manifest.activities.map((activity) => activity.type));
  const topics = manifest.taxonomy.filter((node) => node.type === "topic");
  const domains = manifest.taxonomy.filter((node) => node.type === "domain");
  const go = async (key, payload) => {
    setPending(key);
    setError(null);
    try { await start(payload); } catch (caught) { setError(caught); } finally { setPending(null); }
  };
  const types = ["quiz", "lesson", "code", "conversation", "speaking"].filter((type) => enabled.has(type));
  return (
    <div className="generic-platform">
      <PageHeader kicker={pickText(manifest.displayName, i18n.language)} title={t("practice.title")} />
      <p className="generic-subtitle">{t("practice.subtitle")}</p>
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      {enabled.has("conversation") && <UsageMeter packId={manifest.packId} features={["conversation_sessions", "conversation_turns", "code_hints", "speaking_seconds"]} compact />}
      {types.map((type) => {
        const nodes = topics.filter((node) => available.has(`${type}:${node.code}`));
        if (!nodes.length) return null;
        return (
          <Card key={type} kicker={t(`activity.type.${type}`)} title={type === "conversation" ? label("conversation_name", t("activity.type.conversation")) : t(`practice.heading.${type}`)}>
            <div className="vc-topic-grid">
              {domains.map((domain) => {
                const inDomain = nodes.filter((node) => node.parentCode === domain.code);
                if (!inDomain.length) return null;
                return (
                  <div key={domain.code} className="vc-topic-group">
                    <h3>{pickText(domain.translations, i18n.language, manifest.defaultLanguage)}</h3>
                    {inDomain.map((node) => (
                      <button type="button" key={node.code} className="vc-topic" disabled={Boolean(pending)} aria-busy={pending === `${type}:${node.code}`} onClick={() => go(`${type}:${node.code}`, { type, nodeCode: node.code })}>
                        {topicName(node.code)}{node.level && <em>{node.level}</em>}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          </Card>
        );
      })}
      {enabled.has("reflection") && <Card kicker={t("activity.type.reflection")} title={t("practice.heading.reflection")}><Button variant="secondary" pending={pending === "reflection"} onClick={() => go("reflection", { type: "reflection" })}>{t("practice.startReflection")}</Button></Card>}
    </div>
  );
}

export function ProgressPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.progress"));
  const { activePackId, manifest } = useSession();
  const topicName = useTopicName();
  const progress = useApiQuery(`progress:${activePackId}`, "learners/me/progress", { query: { packId: activePackId } });
  const assessments = useApiQuery(`assessments:${activePackId}`, "assessments", { query: { packId: activePackId } });
  const reflections = useApiQuery(`reflections:${activePackId}`, "learners/me/reflections", { query: { packId: activePackId }, enabled: Boolean(manifest?.activities.some((activity) => activity.type === "reflection")) });
  if (progress.error && [403, 404].includes(progress.error.status)) return <PageError error={progress.error} />;
  const data = progress.data;
  const isLevel = data?.readiness.method === "level_progress";
  const maxTrend = Math.max(1, ...(data?.trend ?? []).map((point) => point.value));
  return (
    <div className="generic-platform">
      <PageHeader kicker={manifest ? pickText(manifest.displayName, i18n.language) : ""} title={t("progress.title")} />
      <p className="generic-subtitle">{t("progress.subtitle")}</p>
      <ErrorBanner error={progress.error} onRetry={progress.refetch} />
      {!data ? <Skeleton lines={8} /> : (
        <div className="vc-stack">
          <section className="platform-card readiness-card"><ReadinessSummary progress={data} /></section>
          {isLevel && (
            <Card kicker={t("progress.levels")} title={t("progress.levelTitle", { level: data.readiness.level })}>
              <ol className="vc-levels">
                {data.readiness.perLevel.map((entry) => (
                  <li key={entry.level} className={entry.achieved ? "done" : entry.level === data.readiness.level ? "current" : ""}>
                    <strong>{entry.level}</strong> <span>{pickText(manifest.levels?.find((level) => level.id === entry.level)?.label, i18n.language, manifest.defaultLanguage)}</span>
                    <p className="vc-hint">{pickText(manifest.levels?.find((level) => level.id === entry.level)?.description, i18n.language, manifest.defaultLanguage)}</p>
                  </li>
                ))}
              </ol>
            </Card>
          )}
          <Card kicker={t("progress.trendKicker")} title={t("progress.trendTitle")}>
            <div className="vc-trend" role="img" aria-label={t("progress.trendAria", { values: data.trend.map((point) => Math.round(point.value)).join(", ") })}>
              {data.trend.map((point) => <div key={point.weekEnding}><i style={{ height: `${Math.max(4, (point.value / maxTrend) * 100)}%` }} /><span>{new Date(point.weekEnding).toLocaleDateString(i18n.language, { day: "numeric", month: "short" })}</span></div>)}
            </div>
            <p className="vc-hint">{t("progress.trendNote")}</p>
          </Card>
          <Card kicker={t("progress.topicsKicker")} title={t("progress.topicsTitle")}>
            <table className="vc-table">
              <caption className="vc-sr">{t("progress.topicsTitle")}</caption>
              <thead><tr><th scope="col">{t("progress.topic")}</th><th scope="col">{t("progress.mastery")}</th><th scope="col">{t("progress.attempts")}</th><th scope="col">{t("progress.confidence")}</th></tr></thead>
              <tbody>
                {manifest.taxonomy.filter((node) => node.type === "topic").map((node) => {
                  const entry = data.mastery.find((item) => item.node === node.code);
                  return <tr key={node.code}><th scope="row">{topicName(node.code)}{node.level ? ` (${node.level})` : ""}</th><td>{entry ? <><ProgressBar value={entry.value} label={topicName(node.code)} /> {Math.round(entry.value)}%</> : <span className="vc-hint">{t("progress.notYet")}</span>}</td><td>{entry?.attempts ?? 0}</td><td><ConfidenceBadge confidence={entry?.confidence ?? "low"} /></td></tr>;
                })}
              </tbody>
            </table>
          </Card>
          <div className="vc-two-col">
            <Card kicker={t("progress.strongKicker")} title={t("progress.strongTitle")}>{data.strong.length ? <ul className="vc-list">{data.strong.map((entry) => <li key={entry.node}>{topicName(entry.node)} · {Math.round(entry.value)}%</li>)}</ul> : <p className="vc-hint">{t("progress.noneYet")}</p>}</Card>
            <Card kicker={t("progress.weakKicker")} title={t("progress.weakTitle")}>{data.weak.length ? <ul className="vc-list">{data.weak.map((entry) => <li key={entry.node}>{topicName(entry.node)} · {Math.round(entry.value)}%</li>)}</ul> : <p className="vc-hint">{t("progress.noneYet")}</p>}</Card>
          </div>
          {assessments.data?.length > 0 && (
            <Card kicker={t("assessment.kicker")} title={t("progress.assessmentHistory")}>
              <ul className="vc-list">{assessments.data.filter((item) => item.overallPercent !== null).map((item) => <li key={item.id}><Link to={`/app/assessment/${item.id}`}>{new Date(item.submittedAt ?? item.startedAt).toLocaleDateString(i18n.language)}</Link> · {item.overallPercent}% · {t(`assessment.status.${item.status}`)}</li>)}</ul>
            </Card>
          )}
          {reflections.data?.length > 0 && (
            <Card kicker={t("activity.type.reflection")} title={t("progress.confidenceCheckins")}>
              <ul className="vc-list">{reflections.data.map((item) => <li key={item.id}>{new Date(item.at).toLocaleDateString(i18n.language)} · {t("reflection.confidenceValue", { value: item.confidence })}</li>)}</ul>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
