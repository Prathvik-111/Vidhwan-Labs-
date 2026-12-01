import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, BrainCircuit, CalendarCheck, ChartNoAxesColumn, Check, Eye, EyeOff, Inbox, MailCheck, MessageSquareText, Sparkles } from "lucide-react";
import { useSession } from "../state/session.jsx";
import { api, usingMockApi } from "../../services/apiClient.js";
import { passwordStrength, validateEmail, validatePassword, normalizeEmail } from "../../shared/validation.js";
import { ErrorBanner, ErrorSummary, Field, Notice, useFieldMessage } from "../components/ui.jsx";
import { useDocumentTitle, useMutation } from "../state/hooks.js";

const DEMO_ACCOUNTS = [
  ["learner@demo.test", "learner"], ["coach@demo.test", "coach"], ["admin@demo.test", "tenantAdmin"],
  ["platform@demo.test", "platformAdmin"], ["student@school.test", "schoolStudent"], ["teacher@school.test", "schoolTeacher"], ["english@ngo.test", "englishLearner"],
];

function AuthLayout({ children }) {
  const { t } = useTranslation();
  return (
    <main className="vc-auth-page">
      <div className="auth-pane">
        <a className="vc-auth-brand" href={import.meta.env.VITE_CORPORATE_URL || "/"}><span>vidhwan.</span><small>{t("auth.brandTag")}</small></a>
        <div className="vc-auth-card">{children}</div>
        <p className="auth-legal"><Link to="/legal/terms">{t("auth.terms")}</Link> · <Link to="/legal/privacy">{t("auth.privacy")}</Link></p>
      </div>
      <aside className="vc-auth-art" aria-hidden="true">
        <span className="auth-art-badge"><Sparkles size={14} /> {t("auth.artBadge")}</span>
        <h2>{t("auth.artTitleA")} <em>{t("auth.artTitleB")}</em></h2>
        <div className="auth-chat">
          <div className="auth-chat-head"><span><BrainCircuit size={18} /></span><div><strong>{t("auth.artCoach")}</strong><small>{t("auth.artCoachStatus")}</small></div></div>
          <p className="auth-bubble auth-bubble-ai">{t("auth.artMsg1")}</p>
          <p className="auth-bubble auth-bubble-me">{t("auth.artMsg2")}</p>
          <p className="auth-bubble auth-bubble-ai">{t("auth.artMsg3")}</p>
        </div>
        <ul className="auth-features">
          <li><CalendarCheck size={20} /><strong>{t("auth.artF1")}</strong>{t("auth.artF1Body")}</li>
          <li><MessageSquareText size={20} /><strong>{t("auth.artF2")}</strong>{t("auth.artF2Body")}</li>
          <li><ChartNoAxesColumn size={20} /><strong>{t("auth.artF3")}</strong>{t("auth.artF3Body")}</li>
        </ul>
      </aside>
    </main>
  );
}

function PasswordInput({ aria, value, onChange, autoComplete }) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  return (
    <div className="vc-password">
      <input {...aria} type={visible ? "text" : "password"} value={value} autoComplete={autoComplete} onChange={(event) => onChange(event.target.value)} />
      <button type="button" className="vc-icon-btn" onClick={() => setVisible((current) => !current)} aria-label={visible ? t("auth.hidePassword") : t("auth.showPassword")}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>
    </div>
  );
}

function useAuthForm(initial, validators) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const set = (key) => (value) => setValues((current) => ({ ...current, [key]: value }));
  const validate = () => {
    const next = {};
    for (const [key, fn] of Object.entries(validators)) { const error = fn(values[key], values); if (error) next[key] = error; }
    setErrors(next);
    return Object.keys(next).length === 0;
  };
  return { values, set, errors, setErrors, validate };
}

/** Where to land after any successful sign-in (password or emailed code). */
function landingFor(data, next) {
  if (next && (next.startsWith("/app") || /^\/invite\/[\w.-]+$/.test(next))) return next;   // relative paths only
  const role = data.memberships[0]?.role;
  return role === "coach" ? "/app/coach" : role === "learner" ? "/app" : "/app/admin";
}

const RESEND_COOLDOWN_SECONDS = 60;

/** "Send again" with a visible cooldown, so an impatient tap doesn't burn the hourly email limit. */
function ResendButton({ onSend, label }) {
  const { t } = useTranslation();
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const mutation = useMutation(onSend);
  useEffect(() => {
    if (until <= Date.now()) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  const remaining = Math.max(0, Math.ceil((until - now) / 1000));
  const send = async () => {
    try {
      await mutation.run();
      setNow(Date.now());
      setUntil(Date.now() + RESEND_COOLDOWN_SECONDS * 1000);
    } catch { /* ErrorBanner shows it */ }
  };
  return (
    <>
      <ErrorBanner error={mutation.error} />
      <button type="button" className="vc-btn vc-btn-secondary" onClick={send} disabled={mutation.pending || remaining > 0}>
        {mutation.pending ? t("common.working") : remaining > 0 ? t("auth.resendIn", { seconds: remaining }) : label}
      </button>
    </>
  );
}

/** Mock mode only: there is no real email, so show what would have been sent. Never rendered against a real API. */
function DemoInbox({ email }) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState([]);
  const load = useCallback(() => {
    if (!usingMockApi || !email) return;
    api.get("dev/outbox", { tenant: false, query: { email } }).then(({ data }) => setMessages(data.messages)).catch(() => setMessages([]));
  }, [email]);
  useEffect(() => { load(); }, [load]);
  if (!usingMockApi) return null;
  const latest = messages[0];
  return (
    <div className="vc-demo-accounts vc-demo-inbox" data-testid="demo-inbox">
      <p><Inbox size={14} aria-hidden="true" /> <strong>{t("auth.demoInbox")}</strong> <button type="button" className="vc-link-btn" onClick={load}>{t("auth.demoInboxRefresh")}</button></p>
      {!latest && <p className="vc-hint">{t("auth.demoInboxEmpty")}</p>}
      {latest?.data.link && <p><Link to={latest.data.link}>{t(`auth.demoInboxLink.${latest.template}`)}</Link></p>}
      {latest?.data.code && <p>{t("auth.demoInboxCode")} <code data-testid="demo-code">{latest.data.code}</code></p>}
    </div>
  );
}

function CheckEmailPanel({ email, title, body }) {
  const { t } = useTranslation();
  return (
    <div className="vc-auth-success" role="status">
      <div><MailCheck size={24} aria-hidden="true" /></div>
      <h1>{title}</h1>
      <span>{body}</span>
      {email && <strong className="auth-email">{email}</strong>}
      <p className="vc-hint">{t("auth.checkSpam")}</p>
      {email && <ResendButton label={t("auth.resendVerification")} onSend={() => api.post("auth/verify-email/resend", { email }, { tenant: false })} />}
      <DemoInbox email={email} />
      <Link className="vc-btn vc-btn-primary" to="/login">{t("auth.backToLogin")}</Link>
    </div>
  );
}

export function LoginPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("auth.loginTitle"));
  const fieldMessage = useFieldMessage();
  const { login } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const form = useAuthForm({ email: "", password: "" }, { email: validateEmail, password: (value) => (value ? null : "required") });
  const mutation = useMutation(async () => login(normalizeEmail(form.values.email), form.values.password));
  const submit = async (event) => {
    event.preventDefault();
    if (!form.validate()) return;
    try {
      const data = await mutation.run();
      navigate(landingFor(data, params.get("next")), { replace: true });
    } catch (error) {
      if (error.fieldErrors) form.setErrors(error.fieldErrors);
    }
  };
  const unverified = mutation.error?.code === "EMAIL_NOT_VERIFIED";
  const email = normalizeEmail(form.values.email);
  return (
    <AuthLayout>
      <form onSubmit={submit} noValidate>
        <p className="vc-auth-kicker">{t("auth.kicker")}</p>
        <h1>{t("auth.loginTitle")}</h1>
        <p className="vc-auth-copy">{t("auth.loginCopy")}</p>
        {params.get("reason") === "session_expired" && <Notice tone="warn">{t("auth.sessionExpired")}</Notice>}
        {params.get("reason") === "deleted" && <Notice tone="success">{t("settings.deletionSignedOut")}</Notice>}
        <ErrorSummary errors={form.errors} labels={{ email: t("auth.email"), password: t("auth.password") }} />
        {unverified ? (
          <div className="auth-unverified">
            <Notice tone="warn">{t("auth.unverifiedBody")}</Notice>
            <ResendButton label={t("auth.resendVerification")} onSend={() => api.post("auth/verify-email/resend", { email }, { tenant: false })} />
            <DemoInbox email={email} />
          </div>
        ) : <ErrorBanner error={mutation.error && !Object.keys(mutation.error.fieldErrors ?? {}).length ? mutation.error : null} />}
        <Field label={t("auth.email")} error={fieldMessage(form.errors.email)}>
          {(aria) => <input {...aria} type="email" inputMode="email" autoComplete="email" value={form.values.email} onChange={(event) => form.set("email")(event.target.value)} />}
        </Field>
        <Field label={t("auth.password")} error={fieldMessage(form.errors.password)}>
          {(aria) => <PasswordInput aria={aria} value={form.values.password} onChange={form.set("password")} autoComplete="current-password" />}
        </Field>
        <div className="vc-auth-options"><Link to={`/login/code${email ? `?email=${encodeURIComponent(email)}` : ""}`}>{t("auth.useCodeLink")}</Link><Link to="/forgot-password">{t("auth.forgotLink")}</Link></div>
        <button className="vc-auth-submit" type="submit" disabled={mutation.pending} aria-busy={mutation.pending}>{mutation.pending ? t("common.working") : t("auth.loginCta")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="vc-auth-switch">{t("auth.newHere")} <Link to="/signup">{t("auth.createAccount")}</Link></p>
        {usingMockApi && (
          <details className="vc-demo-accounts">
            <summary>{t("auth.demoAccounts")}</summary>
            <p className="vc-hint">{t("auth.demoPassword", { password: "Demo@2026" })}</p>
            <ul>{DEMO_ACCOUNTS.map(([email, key]) => <li key={email}><button type="button" className="vc-link-btn" onClick={() => { form.set("email")(email); form.set("password")("Demo@2026"); }}>{email}</button> <span>{t(`auth.demoRole.${key}`)}</span></li>)}</ul>
          </details>
        )}
      </form>
    </AuthLayout>
  );
}

export function SignupPage({ invite = false }) {
  const { t } = useTranslation();
  useDocumentTitle(t(invite ? "auth.inviteTitle" : "auth.signupTitle"));
  const fieldMessage = useFieldMessage();
  const session = useSession();
  const { signup } = session;
  const navigate = useNavigate();
  const { token } = useParams();
  const [inviteInfo, setInviteInfo] = useState(null);
  const [joinError, setJoinError] = useState(null);
  const [joining, setJoining] = useState(false);
  const accept = async () => {
    setJoining(true);
    setJoinError(null);
    try {
      const { data } = await api.post(`invites/${encodeURIComponent(token)}/accept`, {}, { tenant: false });
      await session.refreshMe();
      session.switchTenant(data.tenantId);
      navigate("/app", { replace: true });
    } catch (error) { setJoinError(error); } finally { setJoining(false); }
  };
  const [inviteError, setInviteError] = useState(null);
  const [generic, setGeneric] = useState(false);
  const [pendingEmail, setPendingEmail] = useState(null);
  const form = useAuthForm({ email: "", password: "", accept: false }, { email: validateEmail, password: (value) => validatePassword(value), accept: (value) => (value ? null : "must_be_true") });

  useEffect(() => {
    if (!invite) return;
    api.get(`invites/${encodeURIComponent(token)}`, { tenant: false }).then(({ data }) => setInviteInfo(data)).catch((error) => setInviteError(error));
  }, [invite, token]);

  const mutation = useMutation(async () => signup({ email: normalizeEmail(form.values.email), password: form.values.password, inviteToken: invite ? token : null }));
  const submit = async (event) => {
    event.preventDefault();
    if (!form.validate()) return;
    try {
      const response = await mutation.run();
      if (response.data?.user) navigate("/app/onboarding", { replace: true });
      else if (response.data?.status === "verification_required") setPendingEmail(normalizeEmail(form.values.email));
      else setGeneric(true);
    } catch (error) {
      if (error.fieldErrors) form.setErrors(error.fieldErrors);
    }
  };
  const strength = form.values.password ? passwordStrength(form.values.password) : null;

  if (invite && inviteError) {
    return <AuthLayout><div className="vc-auth-success"><h1>{t("auth.inviteInvalidTitle")}</h1><span>{t("auth.inviteInvalidBody")}</span><Link className="vc-btn vc-btn-secondary" to="/login">{t("auth.backToLogin")}</Link></div></AuthLayout>;
  }
  if (invite && inviteInfo && session.status === "ready") {
    const already = joinError?.details?.reason === "already_member";
    return (
      <AuthLayout>
        <div className="vc-auth-success">
          <div><MailCheck size={24} aria-hidden="true" /></div>
          <h1>{t("auth.inviteAcceptTitle", { tenant: inviteInfo.tenantName })}</h1>
          <span>{t("auth.inviteAcceptBody", { email: session.user?.email ?? "", role: t(`roles.${inviteInfo.role}`) })}</span>
          {already ? <Notice>{t("auth.inviteAlreadyMember", { tenant: inviteInfo.tenantName })}</Notice> : <ErrorBanner error={joinError} />}
          {already ? <Link className="vc-btn vc-btn-primary" to="/app">{t("auth.inviteGoToApp")}</Link>
            : <button type="button" className="vc-auth-submit" onClick={accept} disabled={joining}>{joining ? t("common.working") : t("auth.inviteAcceptCta")} <ArrowRight size={15} aria-hidden="true" /></button>}
          <span className="vc-hint">{t("auth.inviteNotYou")}</span>
        </div>
      </AuthLayout>
    );
  }
  if (pendingEmail) {
    return <AuthLayout><CheckEmailPanel email={pendingEmail} title={t("auth.verifySentTitle")} body={t("auth.verifySentBody")} /></AuthLayout>;
  }
  if (generic) {
    return <AuthLayout><div className="vc-auth-success"><div><Check size={24} aria-hidden="true" /></div><h1>{t("auth.signupGenericTitle")}</h1><span>{t("auth.signupGenericBody")}</span><Link className="vc-btn vc-btn-primary" to="/login">{t("auth.loginCta")}</Link></div></AuthLayout>;
  }
  return (
    <AuthLayout>
      <form onSubmit={submit} noValidate>
        <p className="vc-auth-kicker">{t("auth.kicker")}</p>
        <h1>{t(invite ? "auth.inviteTitle" : "auth.signupTitle")}</h1>
        <p className="vc-auth-copy">{invite && inviteInfo ? t("auth.inviteCopy", { tenant: inviteInfo.tenantName }) : t("auth.signupCopy")}</p>
        <ErrorSummary errors={form.errors} labels={{ email: t("auth.email"), password: t("auth.password"), accept: t("auth.acceptTermsShort") }} />
        <ErrorBanner error={mutation.error && !Object.keys(mutation.error.fieldErrors ?? {}).length ? mutation.error : null} />
        <Field label={t("auth.email")} error={fieldMessage(form.errors.email)}>
          {(aria) => <input {...aria} type="email" inputMode="email" autoComplete="email" value={form.values.email} onChange={(event) => form.set("email")(event.target.value)} />}
        </Field>
        <Field label={t("auth.password")} hint={t("auth.passwordHint")} error={fieldMessage(form.errors.password)} counter={strength && t(`auth.strength.${strength}`)}>
          {(aria) => <PasswordInput aria={aria} value={form.values.password} onChange={form.set("password")} autoComplete="new-password" />}
        </Field>
        <label className="vc-check">
          <input type="checkbox" checked={form.values.accept} onChange={(event) => form.set("accept")(event.target.checked)} aria-invalid={form.errors.accept ? true : undefined} />
          <span>{t("auth.acceptTerms")} <Link to="/legal/terms">{t("auth.terms")}</Link> · <Link to="/legal/privacy">{t("auth.privacy")}</Link></span>
        </label>
        <button className="vc-auth-submit" type="submit" disabled={mutation.pending}>{mutation.pending ? t("common.working") : t(invite ? "auth.inviteCta" : "auth.signupCta")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="vc-auth-switch">{invite ? <Link to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>{t("auth.inviteHaveAccount")}</Link> : <Link to="/login">{t("auth.backToLogin")}</Link>}</p>
      </form>
    </AuthLayout>
  );
}

export function ForgotPasswordPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("auth.forgotTitle"));
  const fieldMessage = useFieldMessage();
  const [sent, setSent] = useState(false);
  const form = useAuthForm({ email: "" }, { email: validateEmail });
  const mutation = useMutation(async () => api.post("auth/forgot", { email: normalizeEmail(form.values.email) }, { tenant: false }));
  const submit = async (event) => {
    event.preventDefault();
    if (!form.validate()) return;
    try { await mutation.run(); setSent(true); } catch (error) { if (error.fieldErrors) form.setErrors(error.fieldErrors); }
  };
  if (sent) return <AuthLayout><div className="vc-auth-success" role="status"><div><Check size={24} aria-hidden="true" /></div><h1>{t("auth.forgotSentTitle")}</h1><span>{t("auth.forgotSentBody")}</span><p className="vc-hint">{t("auth.checkSpam")}</p><DemoInbox email={normalizeEmail(form.values.email)} /><Link className="vc-btn vc-btn-secondary" to="/login">{t("auth.backToLogin")}</Link></div></AuthLayout>;
  return (
    <AuthLayout>
      <form onSubmit={submit} noValidate>
        <p className="vc-auth-kicker">{t("auth.kicker")}</p>
        <h1>{t("auth.forgotTitle")}</h1>
        <p className="vc-auth-copy">{t("auth.forgotCopy")}</p>
        <ErrorBanner error={mutation.error && !Object.keys(mutation.error.fieldErrors ?? {}).length ? mutation.error : null} />
        <Field label={t("auth.email")} error={fieldMessage(form.errors.email)}>
          {(aria) => <input {...aria} type="email" inputMode="email" autoComplete="email" value={form.values.email} onChange={(event) => form.set("email")(event.target.value)} />}
        </Field>
        <button className="vc-auth-submit" type="submit" disabled={mutation.pending}>{mutation.pending ? t("common.working") : t("auth.forgotCta")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="vc-auth-switch"><Link to="/login">{t("auth.backToLogin")}</Link></p>
      </form>
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("auth.resetTitle"));
  const fieldMessage = useFieldMessage();
  const [params] = useSearchParams();
  const [done, setDone] = useState(false);
  const form = useAuthForm({ password: "", confirm: "" }, { password: (value) => validatePassword(value), confirm: (value, all) => (value !== all.password ? "passwords_differ" : null) });
  const mutation = useMutation(async () => api.post("auth/reset", { token: params.get("token") ?? "", password: form.values.password }, { tenant: false }));
  const submit = async (event) => {
    event.preventDefault();
    if (!form.validate()) return;
    try { await mutation.run(); setDone(true); } catch (error) { if (error.fieldErrors) form.setErrors(error.fieldErrors); }
  };
  if (done) return <AuthLayout><div className="vc-auth-success" role="status"><div><Check size={24} aria-hidden="true" /></div><h1>{t("auth.resetDoneTitle")}</h1><Link className="vc-btn vc-btn-primary" to="/login">{t("auth.loginCta")}</Link></div></AuthLayout>;
  return (
    <AuthLayout>
      <form onSubmit={submit} noValidate>
        <p className="vc-auth-kicker">{t("auth.kicker")}</p>
        <h1>{t("auth.resetTitle")}</h1>
        <p className="vc-auth-copy">{t("auth.resetCopy")}</p>
        <ErrorSummary errors={form.errors} labels={{ password: t("auth.newPassword"), confirm: t("auth.confirmPassword"), token: t("auth.resetLink") }} />
        <Field label={t("auth.newPassword")} error={fieldMessage(form.errors.password)}>
          {(aria) => <PasswordInput aria={aria} value={form.values.password} onChange={form.set("password")} autoComplete="new-password" />}
        </Field>
        <Field label={t("auth.confirmPassword")} error={fieldMessage(form.errors.confirm)}>
          {(aria) => <PasswordInput aria={aria} value={form.values.confirm} onChange={form.set("confirm")} autoComplete="new-password" />}
        </Field>
        <button className="vc-auth-submit" type="submit" disabled={mutation.pending}>{mutation.pending ? t("common.working") : t("auth.resetCta")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="vc-auth-switch"><Link to="/login">{t("auth.backToLogin")}</Link></p>
      </form>
    </AuthLayout>
  );
}

export function VerifyEmailPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("auth.verifyTitle"));
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const [state, setState] = useState(token ? "working" : "failed");
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    // The token is single-use: guard against React StrictMode's double effect in development.
    if (!token || started.current) return;
    started.current = true;
    api.post("auth/verify-email", { token }, { tenant: false }).then(() => setState("verified"), () => setState("failed"));
  }, [token]);
  const resend = useMutation(async () => api.post("auth/verify-email/resend", { email: normalizeEmail(email) }, { tenant: false }));

  if (state === "working") return <AuthLayout><div className="vc-auth-success" role="status"><h1>{t("auth.verifyWorking")}</h1></div></AuthLayout>;
  if (state === "verified") {
    return <AuthLayout><div className="vc-auth-success" role="status"><div><Check size={24} aria-hidden="true" /></div><h1>{t("auth.verifyDoneTitle")}</h1><span>{t("auth.verifyDoneBody")}</span><Link className="vc-btn vc-btn-primary" to="/login">{t("auth.loginCta")}</Link></div></AuthLayout>;
  }
  if (sent) return <AuthLayout><CheckEmailPanel email={normalizeEmail(email)} title={t("auth.verifySentTitle")} body={t("auth.verifySentBody")} /></AuthLayout>;
  const submit = async (event) => {
    event.preventDefault();
    if (validateEmail(email)) return;
    try { await resend.run(); setSent(true); } catch { /* ErrorBanner */ }
  };
  return (
    <AuthLayout>
      <form onSubmit={submit} noValidate>
        <p className="vc-auth-kicker">{t("auth.kicker")}</p>
        <h1>{t("auth.verifyFailedTitle")}</h1>
        <p className="vc-auth-copy">{t("auth.verifyFailedBody")}</p>
        <ErrorBanner error={resend.error} />
        <Field label={t("auth.email")}>
          {(aria) => <input {...aria} type="email" inputMode="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />}
        </Field>
        <button className="vc-auth-submit" type="submit" disabled={resend.pending}>{resend.pending ? t("common.working") : t("auth.resendVerification")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="vc-auth-switch"><Link to="/login">{t("auth.backToLogin")}</Link></p>
      </form>
    </AuthLayout>
  );
}

export function CodeLoginPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("auth.codeTitle"));
  const fieldMessage = useFieldMessage();
  const { loginWithCode } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [step, setStep] = useState("email");
  const form = useAuthForm({ email: params.get("email") ?? "", code: "" }, { email: validateEmail });
  const email = normalizeEmail(form.values.email);
  const request = useMutation(async () => api.post("auth/otp/request", { email }, { tenant: false }));
  const verify = useMutation(async () => loginWithCode(email, form.values.code));

  const sendCode = async (event) => {
    event.preventDefault();
    if (!form.validate()) return;
    try { await request.run(); setStep("code"); } catch (error) { if (error.fieldErrors) form.setErrors(error.fieldErrors); }
  };
  const submitCode = async (event) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(form.values.code)) { form.setErrors({ code: "invalid_code" }); return; }
    try {
      const data = await verify.run();
      navigate(landingFor(data, params.get("next")), { replace: true });
    } catch (error) { if (error.fieldErrors) form.setErrors(error.fieldErrors); }
  };

  if (step === "code") {
    return (
      <AuthLayout>
        <form onSubmit={submitCode} noValidate>
          <p className="vc-auth-kicker">{t("auth.kicker")}</p>
          <h1>{t("auth.codeEnterTitle")}</h1>
          <p className="vc-auth-copy">{t("auth.codeEnterCopy", { email })}</p>
          <ErrorBanner error={verify.error && !Object.keys(verify.error.fieldErrors ?? {}).length ? verify.error : null} />
          <Field label={t("auth.codeLabel")} error={fieldMessage(form.errors.code)}>
            {(aria) => (
              <input {...aria} className="auth-code-input" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6}
                value={form.values.code} onChange={(event) => form.set("code")(event.target.value.replace(/\D/g, "").slice(0, 6))} />
            )}
          </Field>
          <button className="vc-auth-submit" type="submit" disabled={verify.pending}>{verify.pending ? t("common.working") : t("auth.loginCta")} <ArrowRight size={15} aria-hidden="true" /></button>
          <div className="auth-resend">
            <ResendButton label={t("auth.codeResend")} onSend={() => api.post("auth/otp/request", { email }, { tenant: false })} />
          </div>
          <DemoInbox email={email} />
          <p className="vc-auth-switch"><button type="button" className="vc-link-btn" onClick={() => { form.set("code")(""); setStep("email"); }}>{t("auth.codeChangeEmail")}</button> · <Link to="/login">{t("auth.usePasswordLink")}</Link></p>
        </form>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout>
      <form onSubmit={sendCode} noValidate>
        <p className="vc-auth-kicker">{t("auth.kicker")}</p>
        <h1>{t("auth.codeTitle")}</h1>
        <p className="vc-auth-copy">{t("auth.codeCopy")}</p>
        <ErrorBanner error={request.error && !Object.keys(request.error.fieldErrors ?? {}).length ? request.error : null} />
        <Field label={t("auth.email")} error={fieldMessage(form.errors.email)}>
          {(aria) => <input {...aria} type="email" inputMode="email" autoComplete="email" value={form.values.email} onChange={(event) => form.set("email")(event.target.value)} />}
        </Field>
        <button className="vc-auth-submit" type="submit" disabled={request.pending}>{request.pending ? t("common.working") : t("auth.codeSendCta")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="vc-auth-switch"><Link to="/login">{t("auth.usePasswordLink")}</Link></p>
      </form>
    </AuthLayout>
  );
}
