import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Check, ShieldCheck } from "lucide-react";
import { api } from "../../services/apiClient.js";
import { trackProductEvent } from "../../services/observability.js";
import { SUPPORTED_LOCALES, validateDisplayName, isValidTimezone } from "../../shared/validation.js";
import { useSession } from "../state/session.jsx";
import { useDocumentTitle } from "../state/hooks.js";
import { chooseLocale, pickText } from "../i18n.js";
import { Button, Card, ErrorBanner, ErrorSummary, Field, Notice, PageHeader, Skeleton, useFieldMessage } from "../components/ui.jsx";
import { ManifestRenderer } from "../components/ManifestRenderer.jsx";

const COMMON_TIMEZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "UTC"];

export function OnboardingPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("onboarding.title"));
  const fieldMessage = useFieldMessage();
  const navigate = useNavigate();
  const session = useSession();
  const { user, role, learnerPacks, packsLoaded } = session;
  const isLearner = role === "learner";
  const steps = isLearner ? ["language", "pack", "about", "goal", "consent"] : ["language", "about"];

  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState({ preferredLanguage: user.preferredLanguage ?? i18n.language ?? "en", displayName: user.displayName ?? "", ageBand: user.ageBand ?? "", timezone: user.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata"), packId: null, goal: "", dailyMinutes: null, fields: {} });
  const [manifest, setManifest] = useState(null);
  const [errors, setErrors] = useState({});
  const [apiError, setApiError] = useState(null);
  const [pending, setPending] = useState(false);
  const [consent, setConsent] = useState({ profile: false, guardian: false, guardianName: "", guardianRelationship: "", voice: false });
  const [recorded, setRecorded] = useState({});
  const [resumed, setResumed] = useState(false);
  const language = i18n.language;

  // Resume a partially completed draft (contract §4 Onboarding).
  useEffect(() => {
    if (!isLearner) return;
    api.get("learners/me/onboarding-draft").then(({ data }) => {
      if (!data) return;
      setDraft((current) => ({ ...current, ...Object.fromEntries(Object.entries(data).filter(([key]) => key !== "savedAt" && key !== "step")) }));
      if (Number.isInteger(data.step) && data.step > 0) { setStep(Math.min(data.step, steps.length - 1)); setResumed(true); }
    }).catch(() => {});
  }, [isLearner]); // eslint-disable-line react-hooks/exhaustive-deps

  const enabledPacks = learnerPacks;
  useEffect(() => {
    if (!draft.packId && enabledPacks.length === 1) setDraft((current) => ({ ...current, packId: enabledPacks[0].packId }));
  }, [enabledPacks, draft.packId]);

  // Never trust a cached manifest: fetch the current projection for the chosen pack.
  useEffect(() => {
    if (!draft.packId) return;
    setManifest(null);
    api.get(`packs/${draft.packId}/manifest`).then(({ data }) => {
      setManifest(data);
      setDraft((current) => ({ ...current, dailyMinutes: current.dailyMinutes ?? data.plan.defaultDailyMinutes, goal: current.goal || (data.goalTypes.length === 1 ? data.goalTypes[0].id : "") }));
    }).catch(setApiError);
  }, [draft.packId]);

  const isMinor = Boolean(manifest && manifest.consent.requiresGuardian && manifest.consent.minorAgeBands.includes(draft.ageBand));
  const ageBands = manifest?.consent.allowedAgeBands ?? ["18_24", "25_34", "35_44", "45_plus"];

  const saveDraft = (nextStep) => {
    if (!isLearner) return;
    api.put("learners/me/onboarding-draft", { ...draft, step: nextStep }).catch(() => {});
  };

  const validateStep = () => {
    const next = {};
    const name = steps[step];
    if (name === "pack" && !draft.packId) next.packId = "required";
    if (name === "about") {
      const nameError = validateDisplayName(draft.displayName);
      if (nameError) next.displayName = nameError;
      if (isLearner && manifest?.consent.ageBandRequired && !draft.ageBand) next.ageBand = "required";
      if (!isValidTimezone(draft.timezone)) next.timezone = "invalid_timezone";
    }
    if (name === "goal") {
      if (!draft.goal) next.goal = "required";
      if (!draft.dailyMinutes) next.dailyMinutes = "required";
      for (const field of manifest?.profileFields ?? []) if (field.required && !draft.fields[field.key]) next[`fields.${field.key}`] = "required";
    }
    if (name === "consent") {
      if (!consent.profile) next.profile = "must_be_true";
      if (isMinor) {
        if (!consent.guardianName.trim()) next["guardian.name"] = "required";
        if (!consent.guardianRelationship) next["guardian.relationship"] = "required";
        if (!consent.guardian) next["guardian.confirmed"] = "must_be_true";
      }
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const goNext = async () => {
    if (!validateStep()) return;
    setApiError(null);
    const name = steps[step];
    setPending(true);
    try {
      if (name === "about") {
        const { data } = await api.patch("me", { displayName: draft.displayName, preferredLanguage: draft.preferredLanguage, timezone: draft.timezone, ...(draft.ageBand ? { ageBand: draft.ageBand } : {}) }, { tenant: false });
        session.setUser(data.user);
        if (!isLearner) { trackProductEvent("onboarding_step_completed", { step: "complete" }); navigate("/app", { replace: true }); return; }
      }
      if (name === "consent") {
        await finish();
        return;
      }
      trackProductEvent("onboarding_step_completed", { step: name });
      saveDraft(step + 1);
      setStep(step + 1);
    } catch (error) {
      setApiError(error);
      if (error.fieldErrors) setErrors(error.fieldErrors);
    } finally {
      setPending(false);
    }
  };

  const finish = async () => {
    // Do not proceed on required consent until the API acknowledges it (contract §11 Consent).
    const results = {};
    const profile = await api.post("consents", { packId: draft.packId, type: "profile", version: manifest.consent.version, granted: true });
    results.profile = profile.data;
    if (isMinor) {
      const guardian = await api.post("consents", { packId: draft.packId, type: "guardian", version: manifest.consent.version, granted: true, guardian: { name: consent.guardianName.trim(), relationship: consent.guardianRelationship, confirmed: true } });
      results.guardian = guardian.data;
    }
    if (consent.voice && manifest.featureFlags.voice_input) {
      results.voice = (await api.post("consents", { packId: draft.packId, type: "voice", version: manifest.consent.version, granted: true })).data;
    }
    setRecorded(results);
    const fields = Object.fromEntries(Object.entries(draft.fields).filter(([, value]) => value !== "" && value !== null && value !== undefined));
    const { data } = await api.post(`learners/me/packs/${draft.packId}/activate`, { goal: draft.goal, dailyMinutes: draft.dailyMinutes, fields, consentVersion: manifest.consent.version, packVersion: manifest.version });
    trackProductEvent("onboarding_step_completed", { step: "complete", packId: draft.packId });
    await session.reloadPacks();
    session.switchPack(draft.packId);
    navigate(data.next === "assessment" ? "/app/assessment?start=1" : "/app/plan", { replace: true });
  };

  const labels = useMemo(() => ({
    displayName: t("onboarding.displayName"), ageBand: t("onboarding.ageBand"), timezone: t("onboarding.timezone"), goal: t("onboarding.goal"), dailyMinutes: t("onboarding.dailyMinutes"), packId: t("onboarding.choosePack"),
    profile: t("onboarding.consentProfileShort"), "guardian.name": t("onboarding.guardianName"), "guardian.relationship": t("onboarding.guardianRelationship"), "guardian.confirmed": t("onboarding.guardianConfirmShort"),
    ...Object.fromEntries((manifest?.profileFields ?? []).map((field) => [`fields.${field.key}`, pickText(field.label, language)])),
  }), [t, manifest, language]);

  if (isLearner && !packsLoaded) return <div className="vc-page"><Skeleton lines={6} /></div>;
  if (isLearner && packsLoaded && !enabledPacks.length) return <div className="vc-page"><Notice tone="warn">{t("onboarding.noPacks")}</Notice></div>;

  const name = steps[step];
  return (
    <div className="vc-page vc-onboarding">
      <PageHeader kicker={t("onboarding.stepOf", { current: step + 1, total: steps.length })} title={t(`onboarding.step.${name}`)} />
      <ol className="vc-steps" aria-label={t("onboarding.progress")}>
        {steps.map((item, index) => <li key={item} className={index < step ? "done" : index === step ? "current" : ""} aria-current={index === step ? "step" : undefined}><span className="vc-step-dot">{index < step ? <Check size={16} aria-hidden="true" /> : index + 1}</span><span className="vc-sr">{t(`onboarding.step.${item}`)}</span></li>)}
      </ol>
      {resumed && step > 0 && <Notice>{t("onboarding.resumed")}</Notice>}
      <Card className="vc-onboarding-card">
        <ErrorSummary errors={errors} labels={labels} />
        <ErrorBanner error={apiError && !Object.keys(apiError.fieldErrors ?? {}).length ? apiError : null} onDismiss={() => setApiError(null)} />

        {name === "language" && (
          <fieldset className="vc-choice-grid">
            <legend>{t("onboarding.chooseLanguage")}</legend>
            {SUPPORTED_LOCALES.map((locale) => (
              <button type="button" key={locale.code} lang={locale.code} className={`vc-choice ${draft.preferredLanguage === locale.code ? "selected" : ""}`} aria-pressed={draft.preferredLanguage === locale.code}
                onClick={() => { setDraft((current) => ({ ...current, preferredLanguage: locale.code })); chooseLocale(locale.code); }}>
                <strong>{locale.endonym}</strong>
              </button>
            ))}
          </fieldset>
        )}

        {name === "pack" && (
          <fieldset className="vc-choice-grid">
            <legend>{t("onboarding.choosePack")}</legend>
            {enabledPacks.map((pack) => (
              <button type="button" key={pack.packId} className={`vc-choice ${draft.packId === pack.packId ? "selected" : ""}`} aria-pressed={draft.packId === pack.packId} disabled={pack.status !== "published"}
                onClick={() => setDraft((current) => ({ ...current, packId: pack.packId, goal: "", dailyMinutes: null, fields: {} }))}>
                <strong>{pickText(pack.displayName, language)}</strong>
                <span>{pickText(pack.description, language)}</span>
                {pack.status !== "published" && <em>{t("onboarding.packMaintenance")}</em>}
              </button>
            ))}
          </fieldset>
        )}

        {name === "about" && (
          <div className="vc-form-grid">
            <Field label={t("onboarding.displayName")} hint={t("onboarding.displayNameHint")} error={fieldMessage(errors.displayName)}>
              {(aria) => <input {...aria} autoComplete="given-name" maxLength={100} value={draft.displayName} onChange={(event) => setDraft((current) => ({ ...current, displayName: event.target.value }))} />}
            </Field>
            {(isLearner || draft.ageBand) && (
              <Field label={t("onboarding.ageBand")} hint={t("onboarding.ageBandHint")} error={fieldMessage(errors.ageBand)}>
                {(aria) => (
                  <select {...aria} value={draft.ageBand} onChange={(event) => setDraft((current) => ({ ...current, ageBand: event.target.value }))}>
                    <option value="">{t("common.choose")}</option>
                    {ageBands.map((band) => <option key={band} value={band}>{t(`ageBand.${band}`)}</option>)}
                  </select>
                )}
              </Field>
            )}
            <Field label={t("onboarding.timezone")} error={fieldMessage(errors.timezone)}>
              {(aria) => (
                <select {...aria} value={draft.timezone} onChange={(event) => setDraft((current) => ({ ...current, timezone: event.target.value }))}>
                  {[...new Set([draft.timezone, ...COMMON_TIMEZONES])].map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                </select>
              )}
            </Field>
          </div>
        )}

        {name === "goal" && manifest && (
          <div className="vc-form-grid">
            <fieldset className="vc-choice-grid vc-choice-compact">
              <legend>{t("onboarding.goal")}</legend>
              {manifest.goalTypes.map((goal) => (
                <button type="button" key={goal.id} className={`vc-choice ${draft.goal === goal.id ? "selected" : ""}`} aria-pressed={draft.goal === goal.id} onClick={() => setDraft((current) => ({ ...current, goal: goal.id }))}><strong>{pickText(goal.label, language, manifest.defaultLanguage)}</strong></button>
              ))}
              {errors.goal && <p className="vc-error-text">{fieldMessage(errors.goal)}</p>}
            </fieldset>
            <fieldset className="vc-choice-grid vc-choice-row">
              <legend>{t("onboarding.dailyMinutes")}</legend>
              {manifest.plan.allowedDailyMinutes.map((minutes) => (
                <button type="button" key={minutes} className={`vc-choice ${draft.dailyMinutes === minutes ? "selected" : ""}`} aria-pressed={draft.dailyMinutes === minutes} onClick={() => setDraft((current) => ({ ...current, dailyMinutes: minutes }))}><strong>{t("common.minutes", { count: minutes })}</strong></button>
              ))}
              <p className="vc-hint">{t("onboarding.dailyMinutesHint")}</p>
            </fieldset>
            <ManifestRenderer fields={manifest.profileFields} values={draft.fields} errors={errors} language={language} packDefault={manifest.defaultLanguage}
              onChange={(key, value) => setDraft((current) => ({ ...current, fields: { ...current.fields, [key]: value } }))} />
          </div>
        )}

        {name === "consent" && manifest && (
          <div className="vc-consent">
            <div className="vc-consent-box">
              <ShieldCheck size={20} aria-hidden="true" />
              <div>
                <h3>{t("onboarding.consentTitle")}</h3>
                <p>{t("onboarding.consentBody")}</p>
                <p className="vc-hint">{t("onboarding.policyVersion", { version: manifest.consent.version })} · <a href="/legal/privacy" target="_blank" rel="noreferrer">{t("auth.privacy")}</a></p>
                <label className="vc-check"><input type="checkbox" checked={consent.profile} onChange={(event) => setConsent((current) => ({ ...current, profile: event.target.checked }))} /><span>{t("onboarding.consentProfile")}</span></label>
                {recorded.profile && <p className="vc-hint">{t("onboarding.consentRecorded", { time: new Date(recorded.profile.grantedAt).toLocaleString(language) })}</p>}
              </div>
            </div>
            {isMinor && (
              <div className="vc-consent-box vc-consent-guardian">
                <ShieldCheck size={20} aria-hidden="true" />
                <div>
                  <h3>{t("onboarding.guardianTitle")}</h3>
                  <p>{t("onboarding.guardianBody")}</p>
                  <Field label={t("onboarding.guardianName")} error={fieldMessage(errors["guardian.name"])}>
                    {(aria) => <input {...aria} maxLength={100} value={consent.guardianName} onChange={(event) => setConsent((current) => ({ ...current, guardianName: event.target.value }))} />}
                  </Field>
                  <Field label={t("onboarding.guardianRelationship")} error={fieldMessage(errors["guardian.relationship"])}>
                    {(aria) => (
                      <select {...aria} value={consent.guardianRelationship} onChange={(event) => setConsent((current) => ({ ...current, guardianRelationship: event.target.value }))}>
                        <option value="">{t("common.choose")}</option>
                        <option value="parent">{t("onboarding.relationship.parent")}</option>
                        <option value="legal_guardian">{t("onboarding.relationship.legal_guardian")}</option>
                      </select>
                    )}
                  </Field>
                  <label className="vc-check"><input type="checkbox" checked={consent.guardian} onChange={(event) => setConsent((current) => ({ ...current, guardian: event.target.checked }))} /><span>{t("onboarding.guardianConfirm")}</span></label>
                </div>
              </div>
            )}
            {manifest.featureFlags.voice_input && (
              <label className="vc-check vc-consent-optional"><input type="checkbox" checked={consent.voice} onChange={(event) => setConsent((current) => ({ ...current, voice: event.target.checked }))} /><span>{t("onboarding.consentVoice")}</span></label>
            )}
          </div>
        )}

        {(name === "goal" || name === "consent") && !manifest && <Skeleton lines={4} />}

        <div className="vc-form-actions">
          {step > 0 && <Button variant="ghost" onClick={() => { setErrors({}); setStep(step - 1); }}>{t("common.back")}</Button>}
          <Button onClick={goNext} pending={pending}>{name === "consent" || (!isLearner && name === "about") ? t("onboarding.finish") : t("common.continue")}</Button>
        </div>
      </Card>
    </div>
  );
}
