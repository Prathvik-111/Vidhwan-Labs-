import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileUp, Trash2 } from "lucide-react";
import { api, usingMockApi } from "../../services/apiClient.js";
import { SUPPORTED_LOCALES, validateDisplayName } from "../../shared/validation.js";
import { useSession } from "../state/session.jsx";
import { useApiQuery, useDocumentTitle } from "../state/hooks.js";
import { applyLocale, pickText } from "../i18n.js";
import { Button, Card, Dialog, EmptyState, ErrorBanner, Field, Notice, PageHeader, ProgressBar, Skeleton, StatusPill, useFieldMessage } from "../components/ui.jsx";
import { UsageMeter } from "../components/UsageMeter.jsx";
import { formatDateTime } from "../../shared/date.js";

// ---------------------------------------------------------------- resume review (P1)
export function ResumePage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.resume"));
  const { activePackId, manifest } = useSession();
  const fieldMessage = useFieldMessage();
  const settings = manifest?.activities.find((activity) => activity.type === "file_review")?.settings;
  const files = useApiQuery(`files:${activePackId}`, "files");
  const [upload, setUpload] = useState(null); // {name, state, progress}
  const [error, setError] = useState(null);
  const [fieldError, setFieldError] = useState(null);
  const [jd, setJd] = useState("");
  const [reviewing, setReviewing] = useState(null);
  const [deleteFile, setDeleteFile] = useState(null);
  const inputRef = useRef(null);
  const cancelled = useRef(false);

  useEffect(() => {
    const processing = files.data?.some((file) => file.scanStatus === "processing");
    if (!processing) return undefined;
    const timer = setTimeout(files.refetch, 700);
    return () => clearTimeout(timer);
  }, [files.data, files.refetch]);

  if (!settings) return <div className="vc-page"><Skeleton lines={4} /></div>;
  const maxMb = (settings.max_bytes / 1048576).toFixed(0);

  const onSelect = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    setFieldError(null);
    setError(null);
    if (!file) return;
    // Client pre-checks mirror the server allow-list; the server stays authoritative.
    if (!settings.accept.includes(file.type) || !file.name.toLowerCase().endsWith(".pdf")) { setFieldError("unsupported_type"); return; }
    if (file.size > settings.max_bytes) { setFieldError("too_large"); return; }
    cancelled.current = false;
    setUpload({ name: file.name, state: "signing", progress: 10 });
    try {
      const { data } = await api.post("files/upload-init", { packId: activePackId, fileName: file.name, mime: file.type, sizeBytes: file.size });
      if (cancelled.current) { await api.del(`files/${data.file.id}`); setUpload(null); return; }
      setUpload({ name: file.name, state: "uploading", progress: 55 });
      const bytes = await file.arrayBuffer();
      await api.put(data.upload.url.replace(/^\//, ""), bytes);
      setUpload({ name: file.name, state: "processing", progress: 85 });
      files.refetch();
      setTimeout(() => setUpload(null), 400);
    } catch (caught) {
      setError(caught);
      setUpload(null);
      if (caught.fieldErrors?.mime) setFieldError(caught.fieldErrors.mime);
      if (caught.fieldErrors?.sizeBytes) setFieldError(caught.fieldErrors.sizeBytes);
    }
  };
  const review = async (file) => {
    setReviewing(file.id);
    setError(null);
    try { await api.post(`files/${file.id}/review`, { jobDescription: jd.trim() || null }); files.refetch(); } catch (caught) { setError(caught); } finally { setReviewing(null); }
  };
  const remove = async () => {
    try { await api.del(`files/${deleteFile.id}`); setDeleteFile(null); files.refetch(); } catch (caught) { setError(caught); }
  };

  return (
    <div className="vc-page">
      <PageHeader kicker={t("resume.kicker")} title={t("resume.title")} />
      <p className="vc-subtitle">{t("resume.subtitle")}</p>
      <Notice>{t("resume.honesty")}</Notice>
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      <Card title={t("resume.uploadTitle")}>
        <p className="vc-hint">{t("resume.rules", { mb: maxMb })}</p>
        <input ref={inputRef} type="file" accept="application/pdf,.pdf" className="vc-sr" id="resume-file" onChange={onSelect} aria-describedby="resume-error" />
        <div className="vc-form-actions">
          <Button onClick={() => inputRef.current?.click()} disabled={Boolean(upload)}><FileUp size={15} aria-hidden="true" /> {t("resume.choose")}</Button>
        </div>
        {fieldError && <p id="resume-error" className="vc-error-text" role="alert">{fieldMessage(fieldError)}</p>}
        {upload && (
          <div className="vc-upload" role="status">
            <span>{upload.name} · {t(`resume.state.${upload.state}`)}</span>
            <ProgressBar value={upload.progress} label={t(`resume.state.${upload.state}`)} />
            {upload.state === "signing" && <button type="button" className="vc-link-btn" onClick={() => { cancelled.current = true; }}>{t("common.cancel")}</button>}
          </div>
        )}
      </Card>
      <Card title={t("resume.filesTitle")}>
        {!files.data ? <Skeleton lines={2} /> : files.data.length === 0 ? <EmptyState title={t("resume.none")} /> : files.data.map((file) => (
          <div key={file.id} className="vc-file">
            <div className="vc-file-head">
              <strong>{file.fileName}</strong>
              <StatusPill status={file.scanStatus}>{t(`resume.state.${file.scanStatus}`)}</StatusPill>
              <span className="vc-hint">{formatDateTime(file.createdAt, i18n.language)}</span>
              <button type="button" className="vc-icon-btn" aria-label={t("resume.delete", { name: file.fileName })} onClick={() => setDeleteFile(file)}><Trash2 size={15} /></button>
            </div>
            {file.scanStatus === "rejected" && <p className="vc-error-text">{t("resume.rejected")}</p>}
            {file.scanStatus === "clean" && !file.analysis && (
              <div className="vc-form-grid">
                <Field label={t("resume.jd")} optional counter={t("common.charCount", { count: jd.length, max: 3000 })}>
                  {(aria) => <textarea {...aria} rows={3} maxLength={3000} value={jd} onChange={(event) => setJd(event.target.value)} />}
                </Field>
                <div className="vc-form-actions"><Button pending={reviewing === file.id} onClick={() => review(file)}>{t("resume.review")}</Button></div>
              </div>
            )}
            {file.analysis && (
              <div className="vc-analysis">
                {[["missing_skills", "missingSkills"], ["weak_descriptions", "weakDescriptions"], ["formatting", "formatting"], ["keyword_gaps", "keywordGaps"]].map(([key, labelKey]) => file.analysis[key]?.length ? (
                  <div key={key}><h3>{t(`resume.analysis.${labelKey}`)}</h3><ul className="vc-list">{file.analysis[key].map((item) => <li key={item}>{item}</li>)}</ul></div>
                ) : null)}
                <p className="vc-hint">{t(usingMockApi ? "resume.aiNote" : "resume.aiNoteLive")}</p>
              </div>
            )}
          </div>
        ))}
        <UsageMeter packId={activePackId} features={["resume_analysis"]} compact />
      </Card>
      <Dialog open={Boolean(deleteFile)} title={t("resume.deleteTitle")} onClose={() => setDeleteFile(null)}
        footer={<><Button variant="ghost" onClick={() => setDeleteFile(null)}>{t("common.cancel")}</Button><Button variant="danger" onClick={remove}>{t("common.delete")}</Button></>}>
        <p>{t("resume.deleteBody")}</p>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------- profile
export function ProfilePage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.profile"));
  const { user, membership, learnerPacks, setUser } = useSession();
  const fieldMessage = useFieldMessage();
  const [name, setName] = useState(user.displayName ?? "");
  const [error, setError] = useState(null);
  const [fieldError, setFieldError] = useState(null);
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);
  const save = async (event) => {
    event.preventDefault();
    const problem = validateDisplayName(name);
    setFieldError(problem);
    if (problem) return;
    setPending(true);
    setSaved(false);
    try { const { data } = await api.patch("me", { displayName: name }, { tenant: false }); setUser(data.user); setSaved(true); } catch (caught) { setError(caught); setFieldError(caught.fieldErrors?.displayName ?? null); } finally { setPending(false); }
  };
  return (
    <div className="vc-page">
      <PageHeader kicker={t("profile.kicker")} title={t("profile.title")} />
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      {saved && <Notice tone="success">{t("common.saved")}</Notice>}
      <Card title={t("profile.details")}>
        <form onSubmit={save} className="vc-form-grid" noValidate>
          <Field label={t("onboarding.displayName")} error={fieldMessage(fieldError)}>
            {(aria) => <input {...aria} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />}
          </Field>
          <dl className="vc-dl">
            <div><dt>{t("auth.email")}</dt><dd>{user.email}</dd></div>
            <div><dt>{t("profile.workspace")}</dt><dd>{membership?.tenantName}</dd></div>
            <div><dt>{t("profile.role")}</dt><dd>{t(`roles.${membership?.role}`)}</dd></div>
            {user.ageBand && <div><dt>{t("onboarding.ageBand")}</dt><dd>{t(`ageBand.${user.ageBand}`)}</dd></div>}
            <div><dt>{t("onboarding.timezone")}</dt><dd>{user.timezone}</dd></div>
          </dl>
          <div className="vc-form-actions"><Button type="submit" pending={pending}>{t("common.save")}</Button></div>
        </form>
      </Card>
      {learnerPacks.some((pack) => pack.activated) && (
        <Card title={t("profile.packs")}>
          <ul className="vc-list">{learnerPacks.filter((pack) => pack.activated).map((pack) => <li key={pack.packId}><strong>{pickText(pack.displayName, i18n.language)}</strong> · {t("common.minutes", { count: pack.learnerPack.dailyMinutes })} · v{pack.learnerPack.packVersion}</li>)}</ul>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- settings
export function SettingsPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("nav.settings"));
  const session = useSession();
  const { user, role, activePackId, manifest, learnerPacks } = session;
  const fieldMessage = useFieldMessage();
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const learnerPack = learnerPacks.find((pack) => pack.packId === activePackId)?.learnerPack;
  const [minutes, setMinutes] = useState(learnerPack?.dailyMinutes ?? null);
  const [goal, setGoal] = useState(learnerPack?.goal ?? "");
  const consents = useApiQuery(`consents:${activePackId}`, "consents", { query: { packId: activePackId }, enabled: role === "learner" && Boolean(activePackId) });
  const [revoke, setRevoke] = useState(null);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [challenge, setChallenge] = useState(null);
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(null);
  const flags = useApiQuery("dev:flags", "dev/flags", { enabled: usingMockApi && role === "platform_admin" });

  useEffect(() => { setMinutes(learnerPack?.dailyMinutes ?? null); setGoal(learnerPack?.goal ?? ""); }, [learnerPack?.dailyMinutes, learnerPack?.goal]);

  const run = async (key, fn, message) => {
    setPending(key);
    setError(null);
    setNotice(null);
    try { await fn(); if (message) setNotice(message); } catch (caught) { setError(caught); } finally { setPending(null); }
  };
  const patchMe = (body, message) => run(Object.keys(body)[0], async () => { const { data } = await api.patch("me", body, { tenant: false }); session.setUser(data.user); if (body.preferredLanguage) applyLocale(body.preferredLanguage); }, message);
  const saveLearning = () => run("learning", async () => { await api.patch(`learners/me/packs/${activePackId}`, { dailyMinutes: minutes, goal }); await session.reloadPacks(); }, t("settings.learningSaved"));
  const doRevoke = () => run("revoke", async () => { await api.post(`consents/${revoke.id}/revoke`, {}); setRevoke(null); consents.refetch(); }, t("settings.consentRevoked"));
  const savePin = () => {
    if (!/^[0-9]{4,6}$/.test(pin)) { setPinError("invalid_pin"); return; }
    setPinError(null);
    run("pin", async () => { await api.post("me/pin", { pin }, { tenant: false }); session.setUser({ ...user, hasPin: true }); setPin(""); }, t("pin.saved"));
  };
  const removePin = () => run("pin", async () => { await api.del("me/pin", undefined, { tenant: false }); session.setUser({ ...user, hasPin: false }); }, t("pin.removed"));
  const openDelete = () => run("delete", async () => { const { data } = await api.get("me/deletion-challenge", { tenant: false }); setChallenge(data.challenge); setTyped(""); setDeleteOpen(true); });
  const confirmDelete = () => run("delete", async () => {
    await api.del("me", { confirmation: typed }, { tenant: false });
    setDeleteOpen(false);
    session.signOutLocally("deleted"); // revokes local state; the request cannot be undone in the UI
  });

  return (
    <div className="vc-page">
      <PageHeader kicker={t("settings.kicker")} title={t("settings.title")} />
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      {notice && <Notice tone="success">{notice}</Notice>}

      <Card title={t("settings.language")} id="language">
        <div className="vc-choice-grid vc-choice-row" role="group" aria-label={t("settings.language")}>
          {SUPPORTED_LOCALES.map((locale) => (
            <button type="button" key={locale.code} lang={locale.code} className={`vc-choice ${user.preferredLanguage === locale.code ? "selected" : ""}`} aria-pressed={user.preferredLanguage === locale.code} disabled={pending === "preferredLanguage"}
              onClick={() => patchMe({ preferredLanguage: locale.code }, t("settings.languageSaved"))}><strong>{locale.endonym}</strong></button>
          ))}
        </div>
        <p className="vc-hint">{t("settings.languageNote")}</p>
      </Card>

      <Card title={t("settings.textSize")}>
        <div className="vc-choice-grid vc-choice-row" role="group" aria-label={t("settings.textSize")}>
          {["normal", "large"].map((size) => <button type="button" key={size} className={`vc-choice ${user.textSize === size ? "selected" : ""}`} aria-pressed={user.textSize === size} onClick={() => patchMe({ textSize: size })}><strong>{t(`settings.size.${size}`)}</strong></button>)}
        </div>
      </Card>

      {role === "learner" && manifest && learnerPack && (
        <Card title={t("settings.learning")} id="learning">
          <fieldset className="vc-choice-grid vc-choice-compact">
            <legend>{t("onboarding.goal")}</legend>
            {manifest.goalTypes.map((item) => <button type="button" key={item.id} className={`vc-choice ${goal === item.id ? "selected" : ""}`} aria-pressed={goal === item.id} onClick={() => setGoal(item.id)}><strong>{pickText(item.label, i18n.language, manifest.defaultLanguage)}</strong></button>)}
          </fieldset>
          <fieldset className="vc-choice-grid vc-choice-row">
            <legend>{t("onboarding.dailyMinutes")}</legend>
            {manifest.plan.allowedDailyMinutes.map((value) => <button type="button" key={value} className={`vc-choice ${minutes === value ? "selected" : ""}`} aria-pressed={minutes === value} onClick={() => setMinutes(value)}><strong>{t("common.minutes", { count: value })}</strong></button>)}
          </fieldset>
          {error?.details?.allowedDailyMinutes && <p className="vc-hint">{t("settings.allowedMinutes", { values: error.details.allowedDailyMinutes.join(", ") })}</p>}
          <p className="vc-hint">{t("settings.learningNote")}</p>
          <div className="vc-form-actions"><Button pending={pending === "learning"} onClick={saveLearning}>{t("common.save")}</Button></div>
        </Card>
      )}

      {role === "learner" && (
        <Card title={t("settings.consents")}>
          {!consents.data ? <Skeleton lines={2} /> : consents.data.length === 0 ? <p className="vc-hint">{t("settings.noConsents")}</p> : (
            <ul className="vc-list">
              {consents.data.map((consent) => (
                <li key={consent.id} className="vc-list-row">
                  <span><strong>{t(`settings.consentType.${consent.type}`)}</strong> · {t("onboarding.policyVersion", { version: consent.version })}</span>
                  <StatusPill status={consent.status}>{t(`settings.consentStatus.${consent.status}`)}</StatusPill>
                  <span className="vc-hint">{formatDateTime(consent.revokedAt ?? consent.grantedAt, i18n.language)}</span>
                  {consent.status === "granted" && <button type="button" className="vc-link-btn" onClick={() => setRevoke(consent)}>{t("settings.withdraw")}</button>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {role === "learner" && activePackId && <Card title={t("usage.title")}><UsageMeter packId={activePackId} /></Card>}

      <Card title={t("pin.title")}>
        <p className="vc-hint">{t("pin.body")}</p>
        {user.hasPin ? <Button variant="secondary" pending={pending === "pin"} onClick={removePin}>{t("pin.remove")}</Button> : (
          <div className="vc-inline-form">
            <Field label={t("pin.new")} error={fieldMessage(pinError)}>
              {(aria) => <input {...aria} inputMode="numeric" autoComplete="off" pattern="[0-9]*" maxLength={6} value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))} />}
            </Field>
            <Button pending={pending === "pin"} onClick={savePin}>{t("pin.set")}</Button>
          </div>
        )}
      </Card>

      {flags.data && (
        <Card title={t("settings.devTitle")}>
          <p className="vc-hint">{t("settings.devBody")}</p>
          {["simulateAiOutage", "simulateSandboxOutage"].map((key) => (
            <label key={key} className="vc-check"><input type="checkbox" checked={flags.data[key]} onChange={async (event) => { const value = event.target.checked; flags.setData((current) => ({ ...current, [key]: value })); await api.post("dev/flags", { [key]: value }, { tenant: false }); flags.refetch(); }} /><span>{t(`settings.dev.${key}`)}</span></label>
          ))}
        </Card>
      )}

      <Card title={t("settings.deleteTitle")} className="vc-danger-zone">
        <p>{t("settings.deleteBody")}</p>
        {session.deletionRequest ? <Notice>{t("settings.deletionStatus", { status: t(`settings.deletion.${session.deletionRequest.status}`) })}</Notice>
          : <Button variant="danger" pending={pending === "delete" && !deleteOpen} onClick={openDelete}>{t("settings.deleteCta")}</Button>}
      </Card>

      <Dialog open={Boolean(revoke)} title={t("settings.withdrawTitle")} onClose={() => setRevoke(null)}
        footer={<><Button variant="ghost" onClick={() => setRevoke(null)}>{t("common.cancel")}</Button><Button variant="danger" pending={pending === "revoke"} onClick={doRevoke}>{t("settings.withdraw")}</Button></>}>
        <p>{revoke && t(`settings.withdrawImpact.${revoke.type}`)}</p>
      </Dialog>

      <Dialog open={deleteOpen} title={t("settings.deleteConfirmTitle")} onClose={() => setDeleteOpen(false)}
        footer={<><Button variant="ghost" onClick={() => setDeleteOpen(false)}>{t("common.cancel")}</Button><Button variant="danger" pending={pending === "delete"} disabled={typed !== challenge} onClick={confirmDelete}>{t("settings.deleteFinal")}</Button></>}>
        <p>{t("settings.deleteConfirmBody")}</p>
        <Field label={t("settings.typeToConfirm", { phrase: challenge })}>
          {(aria) => <input {...aria} autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />}
        </Field>
      </Dialog>
    </div>
  );
}
