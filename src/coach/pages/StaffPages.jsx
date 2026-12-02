import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useSession } from "../state/session.jsx";
import { useApiQuery, useDocumentTitle } from "../state/hooks.js";
import { api } from "../../services/apiClient.js";
import { can } from "../../shared/permissions.js";
import { pickText } from "../i18n.js";
import { Button, Card, ConfidenceBadge, EmptyState, ErrorBanner, Field, Notice, PageHeader, ProgressBar, Skeleton, StatusPill } from "../components/ui.jsx";
import { validateEmail } from "../../shared/validation.js";
import { DataTableExport } from "../components/DataTableExport.jsx";
import { PageError } from "../components/Guards.jsx";
import { formatDate, formatDateTime } from "../../shared/date.js";

const formatMoney = (micros, locale) => new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format((micros ?? 0) / 1e6);
const pct = (value) => (value === null || value === undefined ? "—" : `${Math.round(value * 100)}%`);

function usePackTopicName(packId) {
  const { i18n } = useTranslation();
  const manifest = useApiQuery(`manifest:${packId}`, `packs/${packId}/manifest`, { enabled: Boolean(packId) });
  return (code) => {
    const node = manifest.data?.taxonomy.find((item) => item.code === code);
    return node ? pickText(node.translations, i18n.language, manifest.data.defaultLanguage) : code;
  };
}

// ---------------------------------------------------------------- coach
export function CoachDashboardPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("nav.coach"));
  const { membership, role } = useSession();
  const cohorts = useApiQuery("coach:cohorts", "coach/cohorts");
  const [cohortId, setCohortId] = useState(null);
  const packId = membership?.enabledPacks[0]?.packId;
  const [packChoice, setPackChoice] = useState(null);
  const activePack = packChoice ?? packId;
  const topicName = usePackTopicName(activePack);

  useEffect(() => { if (!cohortId && cohorts.data?.length) setCohortId(cohorts.data[0].id); }, [cohorts.data, cohortId]);
  const summary = useApiQuery(`coach:summary:${cohortId}:${activePack}`, `coach/cohorts/${cohortId}/summary`, { query: { packId: activePack }, enabled: Boolean(cohortId && activePack) });

  if (cohorts.error) return <PageError error={cohorts.error} onRetry={cohorts.refetch} />;
  const data = summary.data;
  const maxBin = Math.max(1, ...(data?.distribution.map((bin) => bin.count) ?? [1]));
  return (
    <div className="vc-page role-dashboard">
      <PageHeader kicker={t("coach.kicker")} title={t("coach.title")}>
        {cohortId && <DataTableExport endpoint="coach/reports/export" body={{ cohortId, packId: activePack, format: "csv" }} allowed={can(role, "coach.reports.export")} />}
      </PageHeader>
      <p className="vc-subtitle">{t("coach.subtitle")}</p>
      {!cohorts.data ? <Skeleton lines={5} /> : cohorts.data.length === 0 ? <EmptyState title={t("coach.noCohorts")}>{t("coach.noCohortsBody")}</EmptyState> : (
        <>
          <div className="vc-filters">
            <label>{t("coach.cohort")}<select value={cohortId ?? ""} onChange={(event) => setCohortId(event.target.value)}>{cohorts.data.map((cohort) => <option key={cohort.id} value={cohort.id}>{cohort.name}</option>)}</select></label>
            {membership.enabledPacks.length > 1 && <label>{t("coach.pack")}<select value={activePack} onChange={(event) => setPackChoice(event.target.value)}>{membership.enabledPacks.map((pack) => <option key={pack.packId} value={pack.packId}>{pickText(pack.displayName, "en")}</option>)}</select></label>}
          </div>
          <ErrorBanner error={summary.error} onRetry={summary.refetch} />
          {!data ? <Skeleton lines={6} /> : (
            <>
              <div className="vc-role-metrics">
                <div><span>{t("coach.learners")}</span><strong>{data.learnerCount}</strong></div>
                <div><span>{t("coach.planCompletion")}</span><strong>{pct(data.planCompletion7d)}</strong></div>
                <div><span>{t("coach.needsSupport")}</span><strong>{data.needsSupport.length}</strong></div>
                <div><span>{t("coach.topicsTracked")}</span><strong>{data.topicAverages.filter((topic) => topic.average !== null).length}</strong></div>
              </div>
              <div className="vc-role-content-grid">
                <Card kicker={t("coach.distributionKicker")} title={t("coach.distribution")} className="vc-role-chart">
                  <div className="vc-role-bars" role="img" aria-label={t("coach.distributionAria", { values: data.distribution.map((bin) => `${bin.range}: ${bin.count}`).join(", ") })}>
                    {data.distribution.map((bin) => <div key={bin.range}><i style={{ height: `${(bin.count / maxBin) * 100}%` }} /><span>{bin.range}</span></div>)}
                  </div>
                  <p className="vc-hint">{t("coach.noLeaderboard")}</p>
                </Card>
                <Card kicker={t("coach.followUp")} title={t("coach.needsSupport")} className="vc-role-list">
                  {data.needsSupport.length === 0 ? <p className="vc-hint">{t("coach.nobody")}</p> : data.needsSupport.map((learner) => (
                    <div className="vc-role-row vc-support-row" key={learner.learnerId}><strong>{learner.displayName}</strong><em>{learner.reasons.map((reason) => t(`coach.reason.${reason.code}`, { count: reason.count, threshold: reason.threshold, value: reason.value })).join(" · ")}</em></div>
                  ))}
                  <p className="vc-hint">{t("coach.rule", { below: data.supportRule.mastery_below, count: data.supportRule.min_weak_topics, completion: Math.round(data.supportRule.plan_completion_below * 100) })}</p>
                </Card>
              </div>
              <Card kicker={t("coach.topicsKicker")} title={t("coach.topicAverages")}>
                <div className="vc-table-wrap"><table className="vc-table"><thead><tr><th scope="col">{t("progress.topic")}</th><th scope="col">{t("coach.average")}</th><th scope="col">{t("coach.learnersWithData")}</th></tr></thead>
                  <tbody>{data.topicAverages.map((topic) => <tr key={topic.node}><th scope="row">{topicName(topic.node)}</th><td>{topic.average === null ? "—" : <><ProgressBar value={topic.average} label={topicName(topic.node)} /> {topic.average}%</>}</td><td>{topic.learners}</td></tr>)}</tbody>
                </table></div>
              </Card>
              <Card kicker={t("coach.learnersKicker")} title={t("coach.learnerTable")}>
                <div className="vc-table-wrap"><table className="vc-table"><thead><tr><th scope="col">{t("coach.learner")}</th><th scope="col">{t("coach.scoreOrLevel")}</th><th scope="col">{t("progress.confidence")}</th><th scope="col">{t("progress.weakTitle")}</th><th scope="col">{t("coach.planCompletion")}</th></tr></thead>
                  <tbody>{data.learners.map((learner) => <tr key={learner.learnerId}><th scope="row">{learner.displayName}</th><td>{learner.level ?? (learner.score === null ? "—" : `${Math.round(learner.score)}%`)}</td><td><ConfidenceBadge confidence={learner.confidence} /></td><td>{learner.weakTopics.map(topicName).join(", ") || "—"}</td><td>{pct(learner.planCompletion7d)}</td></tr>)}</tbody>
                </table></div>
                <p className="vc-hint">{t("coach.indicatorNote")}</p>
              </Card>
            </>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- admin overview
export function AdminOverviewPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.admin"));
  const usage = useApiQuery("admin:usage:30", "admin/usage", { query: { days: 30 } });
  const tenants = useApiQuery("admin:tenants", "admin/tenants");
  if (usage.error) return <PageError error={usage.error} onRetry={usage.refetch} />;
  const data = usage.data;
  const flagged = data?.budgets.filter((budget) => budget.flag === "at_risk" || budget.flag === "exceeded") ?? [];
  return (
    <div className="vc-page role-dashboard">
      <PageHeader kicker={t("admin.kicker")} title={t("admin.title")} />
      {flagged.map((budget) => <Notice key={budget.tenantId} tone="warn">{t(`admin.budgetFlag.${budget.flag}`, { tenant: budget.tenantName, projected: formatMoney(budget.projectedMicros, i18n.language), budget: formatMoney(budget.budgetMicros, i18n.language) })}</Notice>)}
      {!data ? <Skeleton lines={6} /> : (
        <>
          <div className="vc-role-metrics">
            <div><span>{t("admin.tenants")}</span><strong>{tenants.data?.length ?? "—"}</strong></div>
            <div><span>{t("admin.aiCalls")}</span><strong>{data.totals.calls.toLocaleString(i18n.language)}</strong></div>
            <div><span>{t("admin.cacheHitRate")}</span><strong>{pct(data.totals.cacheHitRate)}</strong></div>
            <div><span>{t("admin.cost30")}</span><strong>{formatMoney(data.totals.costMicros, i18n.language)}</strong></div>
          </div>
          <div className="vc-two-col">
            <Card title={t("admin.quickLinks")}>
              <ul className="vc-list"><li><Link to="/app/admin/tenants">{t("nav.adminTenants")}</Link></li><li><Link to="/app/admin/packs">{t("nav.adminPacks")}</Link></li><li><Link to="/app/admin/usage">{t("nav.adminUsage")}</Link></li><li><Link to="/app/admin/audit">{t("nav.adminAudit")}</Link></li></ul>
            </Card>
            <Card title={t("admin.budgets")}>
              {data.budgets.map((budget) => (
                <div key={budget.tenantId} className="vc-budget">
                  <div><strong>{budget.tenantName}</strong> <StatusPill status={budget.flag}>{t(`admin.flag.${budget.flag}`)}</StatusPill></div>
                  {budget.budgetMicros && <ProgressBar value={(budget.spentMicros / budget.budgetMicros) * 100} label={budget.tenantName} color={budget.flag === "ok" ? undefined : "#b08333"} />}
                  <p className="vc-hint">{t("admin.spentOf", { spent: formatMoney(budget.spentMicros, i18n.language), budget: budget.budgetMicros ? formatMoney(budget.budgetMicros, i18n.language) : "—", projected: formatMoney(budget.projectedMicros, i18n.language) })}</p>
                </div>
              ))}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

export function AdminTenantsPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.adminTenants"));
  const { role } = useSession();
  const tenants = useApiQuery("admin:tenants", "admin/tenants");
  const [error, setError] = useState(null);
  const setStatus = async (tenant, status) => {
    try { await api.patch(`admin/tenants/${tenant.id}`, { status }); tenants.refetch(); } catch (caught) { setError(caught); }
  };
  if (tenants.error) return <PageError error={tenants.error} onRetry={tenants.refetch} />;
  return (
    <div className="vc-page">
      <PageHeader kicker={t("admin.kicker")} title={t("nav.adminTenants")} />
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      <Card>
        {!tenants.data ? <Skeleton lines={4} /> : (
          <div className="vc-table-wrap"><table className="vc-table">
            <thead><tr><th scope="col">{t("admin.tenant")}</th><th scope="col">{t("admin.type")}</th><th scope="col">{t("admin.status")}</th><th scope="col">{t("admin.packs")}</th><th scope="col">{t("coach.learners")}</th><th scope="col">{t("admin.budget")}</th>{role === "platform_admin" && <th scope="col">{t("admin.actions")}</th>}</tr></thead>
            <tbody>{tenants.data.map((tenant) => (
              <tr key={tenant.id}>
                <th scope="row">{tenant.name}</th><td>{t(`admin.tenantType.${tenant.type}`)}</td><td><StatusPill status={tenant.status}>{t(`admin.tenantStatus.${tenant.status}`)}</StatusPill></td>
                <td>{tenant.enabledPacks.join(", ")}</td><td>{tenant.learnerCount}</td><td>{tenant.budgetMonthlyMicros ? formatMoney(tenant.budgetMonthlyMicros, i18n.language) : "—"}</td>
                {role === "platform_admin" && <td>{tenant.status === "active" ? <button type="button" className="vc-link-btn" onClick={() => setStatus(tenant, "suspended")}>{t("admin.suspend")}</button> : <button type="button" className="vc-link-btn" onClick={() => setStatus(tenant, "active")}>{t("admin.reactivate")}</button>}</td>}
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <p className="vc-hint">{t(role === "platform_admin" ? "admin.platformScope" : "admin.tenantScope")}</p>
      </Card>
    </div>
  );
}

export function AdminPacksPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.adminPacks"));
  const { role, activeTenantId } = useSession();
  const packs = useApiQuery("admin:packs", "admin/packs");
  const [error, setError] = useState(null);
  const [manifestText, setManifestText] = useState("");
  const [validation, setValidation] = useState(null);
  const [pending, setPending] = useState(null);
  const toggle = async (pack) => {
    setPending(pack.packId);
    try { await api.post(`admin/tenants/${activeTenantId}/packs/${pack.packId}`, { enabled: !pack.enabledForTenant }); packs.refetch(); } catch (caught) { setError(caught); } finally { setPending(null); }
  };
  const lifecycle = async (pack, version, status) => {
    try { await api.post(`admin/packs/${pack.packId}/versions/${version}/status`, { status }); packs.refetch(); } catch (caught) { setError(caught); }
  };
  const validate = async () => {
    setValidation(null);
    let manifest;
    try { manifest = JSON.parse(manifestText); } catch { setValidation({ valid: false, errors: [{ path: "$", message: t("admin.invalidJson") }] }); return; }
    try { setValidation((await api.post("admin/packs/validate", { manifest })).data); } catch (caught) { setError(caught); }
  };
  if (packs.error) return <PageError error={packs.error} onRetry={packs.refetch} />;
  return (
    <div className="vc-page">
      <PageHeader kicker={t("admin.kicker")} title={t("nav.adminPacks")} />
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      <Card>
        {!packs.data ? <Skeleton lines={4} /> : (
          <div className="vc-table-wrap"><table className="vc-table">
            <thead><tr><th scope="col">{t("admin.pack")}</th><th scope="col">{t("admin.safety")}</th><th scope="col">{t("admin.versions")}</th><th scope="col">{t("admin.contentReview")}</th><th scope="col">{t("admin.enabledHere")}</th></tr></thead>
            <tbody>{packs.data.map((pack) => (
              <tr key={pack.packId}>
                <th scope="row">{pickText(pack.displayName, i18n.language)}<br /><code>{pack.packId}</code></th>
                <td>{t(`admin.safetyProfile.${pack.safetyProfile}`)}</td>
                <td>{pack.versions.map((version) => (
                  <div key={version.version}>v{version.version} <StatusPill status={version.status}>{t(`admin.packStatus.${version.status}`)}</StatusPill>
                    {role === "platform_admin" && version.status === "published" && <button type="button" className="vc-link-btn" onClick={() => lifecycle(pack, version.version, "retired")}>{t("admin.retire")}</button>}
                  </div>
                ))}</td>
                <td>{t("admin.questions", { count: pack.questionCount })}<br /><span className="vc-hint">{pack.contentReview}</span></td>
                <td><label className="vc-check"><input type="checkbox" checked={pack.enabledForTenant} disabled={pending === pack.packId} onChange={() => toggle(pack)} /><span className="vc-sr">{t("admin.enabledHere")}</span></label></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      <Card title={t("admin.validateTitle")}>
        <p className="vc-hint">{t("admin.validateBody")}</p>
        <label className="vc-sr" htmlFor="manifest-json">{t("admin.manifestJson")}</label>
        <textarea id="manifest-json" className="vc-code-input" rows={8} spellCheck={false} value={manifestText} onChange={(event) => setManifestText(event.target.value)} placeholder='{"schema_version": "1.0", ...}' />
        <div className="vc-form-actions"><Button variant="secondary" onClick={validate} disabled={!manifestText.trim()}>{t("admin.validate")}</Button></div>
        {validation && (validation.valid ? <Notice tone="success">{t("admin.valid")}</Notice> : <div className="vc-error-summary" role="alert"><strong>{t("admin.invalid", { count: validation.errors.length })}</strong><ul>{validation.errors.map((item, index) => <li key={index}><code>{item.path}</code>: {item.message}</li>)}</ul></div>)}
      </Card>
    </div>
  );
}

export function AdminUsagePage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.adminUsage"));
  const [days, setDays] = useState(30);
  const [tenantId, setTenantId] = useState("");
  const tenants = useApiQuery("admin:tenants", "admin/tenants");
  const usage = useApiQuery(`admin:usage:${days}:${tenantId}`, "admin/usage", { query: { days, tenantId } });
  if (usage.error) return <PageError error={usage.error} onRetry={usage.refetch} />;
  const data = usage.data;
  const maxDay = Math.max(1, ...(data?.byDay.map((row) => row.costMicros) ?? [1]));
  const table = (rows, labelFn) => (
    <div className="vc-table-wrap"><table className="vc-table">
      <thead><tr><th scope="col">{t("admin.group")}</th><th scope="col">{t("admin.aiCalls")}</th><th scope="col">{t("admin.tokens")}</th><th scope="col">{t("admin.cacheHitRate")}</th><th scope="col">{t("admin.limitHits")}</th><th scope="col">{t("admin.activeLearners")}</th><th scope="col">{t("admin.cost")}</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.key}><th scope="row">{labelFn(row)}</th><td>{row.calls}</td><td>{(row.inputTokens + row.outputTokens).toLocaleString(i18n.language)}</td><td>{pct(row.cacheHitRate)}</td><td>{row.limitHits}</td><td>{row.activeLearners}</td><td>{formatMoney(row.costMicros, i18n.language)}</td></tr>)}</tbody>
    </table></div>
  );
  return (
    <div className="vc-page">
      <PageHeader kicker={t("admin.kicker")} title={t("nav.adminUsage")}>
        <DataTableExport endpoint="admin/usage/export" body={{ tenantId: tenantId || null }} label={t("admin.exportMonthly")} />
      </PageHeader>
      <div className="vc-filters">
        <label>{t("admin.window")}<select value={days} onChange={(event) => setDays(Number(event.target.value))}>{[7, 30, 90].map((value) => <option key={value} value={value}>{t("admin.days", { count: value })}</option>)}</select></label>
        {tenants.data?.length > 1 && <label>{t("admin.tenant")}<select value={tenantId} onChange={(event) => setTenantId(event.target.value)}><option value="">{t("admin.allTenants")}</option>{tenants.data.map((tenant) => <option key={tenant.id} value={tenant.id}>{tenant.name}</option>)}</select></label>}
      </div>
      {!data ? <Skeleton lines={8} /> : (
        <div className="vc-stack">
          <div className="vc-role-metrics">
            <div><span>{t("admin.aiCalls")}</span><strong>{data.totals.calls.toLocaleString(i18n.language)}</strong></div>
            <div><span>{t("admin.cacheHitRate")}</span><strong>{pct(data.totals.cacheHitRate)}</strong></div>
            <div><span>{t("admin.limitHits")}</span><strong>{data.totals.limitHits}</strong></div>
            <div><span>{t("admin.costPerLearner")}</span><strong>{formatMoney(data.totals.costPerActiveLearnerMicros, i18n.language)}</strong></div>
          </div>
          <Card kicker={t("admin.byDayKicker")} title={t("admin.byDay")}>
            <div className="vc-role-bars vc-day-bars" role="img" aria-label={t("admin.byDayAria")}>{data.byDay.map((row) => <div key={row.key} title={`${row.key}: ${formatMoney(row.costMicros, i18n.language)}`}><i style={{ height: `${(row.costMicros / maxDay) * 100}%` }} /></div>)}</div>
            <p className="vc-hint">{t("admin.speechSeconds", { seconds: data.totals.speechSeconds.toLocaleString(i18n.language) })}</p>
          </Card>
          <Card title={t("admin.byTenant")}>{table(data.byTenant, (row) => row.label)}</Card>
          <Card title={t("admin.byPack")}>{table(data.byPack, (row) => row.key)}</Card>
          <Card title={t("admin.byFeature")}>{table(data.byFeature, (row) => t(`usage.feature.${row.key}`, { defaultValue: row.key }))}</Card>
          <Card title={t("admin.byModel")}>{table(data.byModel, (row) => row.key)}</Card>
          <Card title={t("admin.projections")}>
            <ul className="vc-list">{data.projections.map((row) => <li key={row.learners}>{t("admin.projectionRow", { learners: row.learners.toLocaleString(i18n.language), cost: formatMoney(row.monthlyCostMicros, i18n.language) })}</li>)}</ul>
            <p className="vc-hint">{t("admin.projectionNote")}</p>
          </Card>
        </div>
      )}
    </div>
  );
}

export function AdminAuditPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.adminAudit"));
  const [cursor, setCursor] = useState(null);
  const [history, setHistory] = useState([]);
  const audit = useApiQuery(`admin:audit:${cursor ?? "first"}`, "admin/audit", { query: { limit: 20, cursor } });
  if (audit.error && audit.error.code !== "INVALID_CURSOR") return <PageError error={audit.error} onRetry={audit.refetch} />;
  return (
    <div className="vc-page">
      <PageHeader kicker={t("admin.kicker")} title={t("nav.adminAudit")} />
      {audit.error?.code === "INVALID_CURSOR" && <Notice tone="warn">{t("errors.INVALID_CURSOR")} <button type="button" className="vc-link-btn" onClick={() => { setCursor(null); setHistory([]); }}>{t("admin.restart")}</button></Notice>}
      <Card>
        {!audit.data ? <Skeleton lines={6} /> : audit.data.length === 0 ? <EmptyState title={t("admin.noAudit")} /> : (
          <div className="vc-table-wrap"><table className="vc-table">
            <thead><tr><th scope="col">{t("admin.when")}</th><th scope="col">{t("admin.actor")}</th><th scope="col">{t("admin.action")}</th><th scope="col">{t("admin.target")}</th><th scope="col">{t("admin.outcome")}</th></tr></thead>
            <tbody>{audit.data.map((row) => <tr key={row.id}><td>{formatDateTime(row.at, i18n.language)}</td><td>{row.actorName}{row.actorRole && <> <span className="vc-hint">({t(`roles.${row.actorRole}`)})</span></>}</td><td><code>{row.action}</code></td><td><code>{String(row.target).slice(0, 40)}</code></td><td>{row.outcome}</td></tr>)}</tbody>
          </table></div>
        )}
        <div className="vc-form-actions">
          <Button variant="ghost" disabled={!history.length} onClick={() => { const previous = [...history]; const last = previous.pop(); setHistory(previous); setCursor(last ?? null); }}>{t("common.back")}</Button>
          <Button variant="secondary" disabled={!audit.meta?.nextCursor} onClick={() => { setHistory((current) => [...current, cursor]); setCursor(audit.meta.nextCursor); }}>{t("common.next")}</Button>
        </div>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- website enquiries (platform admins)
const ENQUIRY_STATUSES = ["new", "contacted", "closed", "spam"];

export function AdminEnquiriesPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.adminEnquiries"));
  const [filter, setFilter] = useState("new");
  const [saving, setSaving] = useState(null);
  const [actionError, setActionError] = useState(null);
  const list = useApiQuery(`admin:enquiries:${filter}`, "admin/enquiries", { query: filter === "all" ? {} : { status: filter } });
  if (list.error) return <PageError error={list.error} onRetry={list.refetch} />;
  const counts = list.meta?.counts ?? {};
  const setStatus = async (row, status) => {
    setSaving(row.id); setActionError(null);
    try { await api.patch(`admin/enquiries/${row.id}`, { status }); await list.refetch(); }
    catch (error) { setActionError(error); }
    finally { setSaving(null); }
  };
  return (
    <div className="vc-page">
      <PageHeader kicker={t("admin.kicker")} title={t("nav.adminEnquiries")} />
      <p className="vc-hint">{t("enquiries.subtitle")}</p>
      <div className="vc-chip-row" role="group" aria-label={t("enquiries.filter")}>
        {["new", "contacted", "closed", "spam", "all"].map((key) => (
          <button key={key} type="button" className={`vc-chip ${filter === key ? "selected" : ""}`} aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {t(`enquiries.status.${key}`)}{key !== "all" && counts[key] !== undefined ? ` (${counts[key]})` : ""}
          </button>
        ))}
      </div>
      {actionError && <ErrorBanner error={actionError} />}
      {!list.data ? <Card><Skeleton lines={5} /></Card> : list.data.length === 0 ? <Card><EmptyState title={t("enquiries.empty")}>{t("enquiries.emptyBody")}</EmptyState></Card> : (
        <div className="vc-enquiry-list">
          {list.data.map((row) => (
            <Card key={row.id} className="vc-enquiry">
              <div className="vc-enquiry-head">
                <div>
                  <strong>{row.name}</strong>{row.organisation && row.organisation !== "Website enquiry" && <span className="vc-hint"> · {row.organisation}</span>}
                  <p className="vc-hint">{formatDateTime(row.createdAt, i18n.language)} · {t(`enquiries.type.${row.enquiryType}`, { defaultValue: row.enquiryType })}</p>
                </div>
                <StatusPill status={row.status}>{t(`enquiries.status.${row.status}`)}</StatusPill>
              </div>
              <p className="vc-enquiry-message">{row.message}</p>
              <p className="vc-enquiry-contact"><a href={`mailto:${row.email}`}>{row.email}</a>{row.phone && <> · <a href={`tel:${row.phone.replace(/[^+\d]/g, "")}`}>{row.phone}</a></>}</p>
              <label className="vc-enquiry-status">{t("enquiries.setStatus")}
                <select value={row.status} disabled={saving === row.id} onChange={(event) => setStatus(row, event.target.value)}>
                  {ENQUIRY_STATUSES.map((status) => <option key={status} value={status}>{t(`enquiries.status.${status}`)}</option>)}
                </select>
              </label>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- organisation people & cohorts
const MAX_INVITES = 50;

export function AdminPeoplePage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.adminPeople"));
  const { activeTenantId: tid, membership } = useSession();
  const members = useApiQuery(`people:members:${tid}`, `tenants/${tid}/members`, { enabled: Boolean(tid) });
  const cohorts = useApiQuery(`people:cohorts:${tid}`, `tenants/${tid}/cohorts`, { enabled: Boolean(tid) });
  const [cohortId, setCohortId] = useState(null);
  const cohortMembers = useApiQuery(`people:cohort:${cohortId}`, `cohorts/${cohortId}/members`, { enabled: Boolean(cohortId) });
  const enabledPacks = membership?.enabledPacks ?? [];
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(null);

  // invite form
  const [role, setRole] = useState("learner");
  const [inviteCohort, setInviteCohort] = useState("");
  const [emails, setEmails] = useState("");
  const [emailError, setEmailError] = useState(null);
  const [results, setResults] = useState(null);
  const [copied, setCopied] = useState(false);
  // cohort form
  const [cohortName, setCohortName] = useState("");
  const [cohortPacks, setCohortPacks] = useState([]);
  const [nameError, setNameError] = useState(null);
  const [addUser, setAddUser] = useState("");

  useEffect(() => { if (!cohortId && cohorts.data?.length) setCohortId(cohorts.data[0].id); }, [cohorts.data, cohortId]);
  useEffect(() => { setCohortPacks(enabledPacks.map((pack) => pack.packId)); }, [membership?.tenantId]); // eslint-disable-line react-hooks/exhaustive-deps

  const invite = async (event) => {
    event.preventDefault();
    setEmailError(null); setResults(null); setError(null); setCopied(false);
    const list = [...new Set(emails.split(/[\s,;]+/).map((item) => item.trim().toLowerCase()).filter(Boolean))];
    const bad = list.find((item) => validateEmail(item));
    if (bad) { setEmailError(t("people.badEmail", { email: bad })); return; }
    if (list.length > MAX_INVITES) { setEmailError(t("people.tooMany", { max: MAX_INVITES })); return; }
    setPending("invite");
    const body = { role, ...(inviteCohort ? { cohortId: inviteCohort } : {}) };
    try {
      if (!list.length) {
        const { data } = await api.post(`tenants/${tid}/invites`, body);
        setResults({ link: data.inviteUrl, expiresAt: data.expiresAt });
      } else {
        const sent = [];
        for (const email of list) {
          try { await api.post(`tenants/${tid}/invites`, { ...body, email }); sent.push({ email, ok: true }); }
          catch (caught) { sent.push({ email, ok: false, code: caught.code }); }
        }
        setResults({ sent });
        if (sent.every((item) => item.ok)) setEmails("");
      }
    } catch (caught) { setError(caught); } finally { setPending(null); }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(results.link); setCopied(true); } catch { setCopied(false); }
  };

  const createCohort = async (event) => {
    event.preventDefault();
    const name = cohortName.trim();
    if (!name) { setNameError(t("people.cohortNameRequired")); return; }
    setNameError(null); setPending("cohort"); setError(null);
    try {
      const { data } = await api.post(`tenants/${tid}/cohorts`, { name, enabledPacks: cohortPacks });
      setCohortName(""); await cohorts.refetch(); setCohortId(data.id);
    } catch (caught) {
      if (caught.code === "CONFLICT") setNameError(t("people.cohortExists")); else setError(caught);
    } finally { setPending(null); }
  };

  const inCohort = new Set((cohortMembers.data ?? []).map((item) => item.userId));
  const candidates = (members.data ?? []).filter((item) => !inCohort.has(item.userId) && item.role !== "platform_admin");
  const addMember = async () => {
    const user = candidates.find((item) => item.userId === addUser);
    if (!user) return;
    setPending("add"); setError(null);
    try {
      await api.post(`cohorts/${cohortId}/members`, { userId: user.userId, role: user.role === "learner" ? "learner" : "coach" });
      setAddUser(""); await Promise.all([cohortMembers.refetch(), cohorts.refetch()]);
    } catch (caught) { setError(caught); } finally { setPending(null); }
  };
  const removeMember = async (userId) => {
    setPending(`remove:${userId}`); setError(null);
    try { await api.del(`cohorts/${cohortId}/members/${userId}`); await Promise.all([cohortMembers.refetch(), cohorts.refetch()]); }
    catch (caught) { setError(caught); } finally { setPending(null); }
  };

  if (members.error) return <PageError error={members.error} onRetry={members.refetch} />;
  const name = (item) => item.displayName || item.email;
  return (
    <div className="vc-page">
      <PageHeader kicker={t("admin.kicker")} title={t("nav.adminPeople")} />
      <p className="vc-subtitle">{t("people.subtitle")}</p>
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      <div className="vc-people-grid">
        <Card kicker={t("people.inviteKicker")} title={t("people.inviteTitle")}>
          <form onSubmit={invite} noValidate>
            <Field label={t("people.role")}>
              {(aria) => <select {...aria} value={role} onChange={(event) => setRole(event.target.value)}>{["learner", "coach", "tenant_admin"].map((item) => <option key={item} value={item}>{t(`roles.${item}`)}</option>)}</select>}
            </Field>
            <Field label={t("people.cohort")} optional>
              {(aria) => <select {...aria} value={inviteCohort} onChange={(event) => setInviteCohort(event.target.value)}><option value="">{t("people.noCohort")}</option>{(cohorts.data ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
            </Field>
            <Field label={t("people.emails")} hint={t("people.emailsHint")} optional error={emailError}>
              {(aria) => <textarea {...aria} rows={4} value={emails} onChange={(event) => setEmails(event.target.value)} placeholder="name@college.edu" />}
            </Field>
            <Button type="submit" pending={pending === "invite"}>{emails.trim() ? t("people.sendInvites") : t("people.createLink")}</Button>
          </form>
          {results?.link && (
            <div className="vc-invite-link" role="status">
              <p>{t("people.linkReady", { date: formatDate(results.expiresAt, i18n.language) })}</p>
              <code>{results.link}</code>
              <Button variant="secondary" onClick={copy}>{copied ? t("people.copied") : t("people.copy")}</Button>
              <p className="vc-hint">{t("people.linkOnce")}</p>
            </div>
          )}
          {results?.sent && (
            <ul className="vc-list" role="status">
              {results.sent.map((item) => <li key={item.email}>{item.email} · {item.ok ? t("people.sent") : t("people.notSent")}</li>)}
            </ul>
          )}
        </Card>

        <Card kicker={t("people.cohortsKicker")} title={t("people.newCohort")}>
          <form onSubmit={createCohort} noValidate>
            <Field label={t("people.cohortName")} error={nameError}>
              {(aria) => <input {...aria} value={cohortName} maxLength={120} onChange={(event) => setCohortName(event.target.value)} placeholder={t("people.cohortNamePlaceholder")} />}
            </Field>
            {enabledPacks.length > 0 && (
              <fieldset className="vc-people-packs"><legend>{t("people.cohortPacks")}</legend>
                {enabledPacks.map((pack) => (
                  <label key={pack.packId} className="vc-check"><input type="checkbox" checked={cohortPacks.includes(pack.packId)} onChange={(event) => setCohortPacks((current) => (event.target.checked ? [...current, pack.packId] : current.filter((item) => item !== pack.packId)))} /><span>{pickText(pack.displayName, i18n.language)}</span></label>
                ))}
              </fieldset>
            )}
            <Button type="submit" variant="secondary" pending={pending === "cohort"}>{t("people.createCohort")}</Button>
          </form>
        </Card>
      </div>

      <Card kicker={t("people.cohortsKicker")} title={t("people.cohortMembers")} className="vc-people-cohort">
        {!cohorts.data ? <Skeleton lines={3} /> : cohorts.data.length === 0 ? <EmptyState title={t("people.noCohorts")}>{t("people.noCohortsBody")}</EmptyState> : (
          <>
            <div className="vc-filters">
              <label>{t("people.cohort")}<select value={cohortId ?? ""} onChange={(event) => setCohortId(event.target.value)}>{cohorts.data.map((item) => <option key={item.id} value={item.id}>{item.name} ({t("people.learnerCount", { count: item.learnerCount })})</option>)}</select></label>
              <label>{t("people.addPerson")}<select value={addUser} onChange={(event) => setAddUser(event.target.value)}><option value="">{t("people.choosePerson")}</option>{candidates.map((item) => <option key={item.userId} value={item.userId}>{name(item)} · {t(`roles.${item.role}`)}</option>)}</select></label>
              <Button variant="secondary" disabled={!addUser} pending={pending === "add"} onClick={addMember}>{t("people.add")}</Button>
            </div>
            {!cohortMembers.data ? <Skeleton lines={3} /> : cohortMembers.data.length === 0 ? <p className="vc-hint">{t("people.cohortEmpty")}</p> : (
              <div className="vc-table-wrap"><table className="vc-table">
                <thead><tr><th scope="col">{t("people.name")}</th><th scope="col">{t("people.inCohortAs")}</th><th scope="col"><span className="vc-sr">{t("admin.actions")}</span></th></tr></thead>
                <tbody>{cohortMembers.data.map((item) => (
                  <tr key={item.userId}><th scope="row">{name(item)}</th><td>{t(`roles.${item.role}`)}</td>
                    <td><button type="button" className="vc-link-btn" disabled={pending === `remove:${item.userId}`} onClick={() => removeMember(item.userId)}>{t("people.remove")}<span className="vc-sr"> {name(item)}</span></button></td></tr>
                ))}</tbody>
              </table></div>
            )}
          </>
        )}
      </Card>

      <Card kicker={t("people.membersKicker")} title={t("people.membersTitle", { count: members.data?.length ?? 0 })}>
        {!members.data ? <Skeleton lines={4} /> : (
          <div className="vc-table-wrap"><table className="vc-table">
            <thead><tr><th scope="col">{t("people.name")}</th><th scope="col">{t("auth.email")}</th><th scope="col">{t("people.role")}</th></tr></thead>
            <tbody>{members.data.map((item) => <tr key={item.userId}><th scope="row">{item.displayName || "—"}</th><td>{item.email}</td><td>{t(`roles.${item.role}`)}</td></tr>)}</tbody>
          </table></div>
        )}
        <p className="vc-hint">{t("people.privacy")}</p>
      </Card>
    </div>
  );
}
