import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, BrainCircuit, Check, Eye, EyeOff } from "lucide-react";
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
  return (
    <main className="auth-page">
      <a className="auth-brand" href={import.meta.env.VITE_CORPORATE_URL || "/"}><span>vidhwan.</span><small>TECHNO SOLUTION</small></a>
      <div className="auth-card">{children}</div>
      <div className="auth-art" aria-hidden="true"><div className="auth-orbit orbit-a" /><div className="auth-orbit orbit-b" /><div className="auth-assistant"><BrainCircuit size={38} /><span>Ready to learn</span></div></div>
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
      const next = params.get("next");
      const role = data.memberships[0]?.role;
      navigate(next && next.startsWith("/app") ? next : role === "coach" ? "/app/coach" : role === "learner" ? "/app" : "/app/admin", { replace: true });
    } catch (error) {
      if (error.fieldErrors) form.setErrors(error.fieldErrors);
    }
  };
  return (
    <AuthLayout>
      <form onSubmit={submit} noValidate>
        <p className="auth-kicker">{t("auth.kicker")}</p>
        <h1>{t("auth.loginTitle")}</h1>
        <p className="auth-copy">{t("auth.loginCopy")}</p>
        {params.get("reason") === "session_expired" && <Notice tone="warn">{t("auth.sessionExpired")}</Notice>}
        {params.get("reason") === "deleted" && <Notice tone="success">{t("settings.deletionSignedOut")}</Notice>}
        <ErrorSummary errors={form.errors} labels={{ email: t("auth.email"), password: t("auth.password") }} />
        <ErrorBanner error={mutation.error && !Object.keys(mutation.error.fieldErrors ?? {}).length ? mutation.error : null} />
        <Field label={t("auth.email")} error={fieldMessage(form.errors.email)}>
          {(aria) => <input {...aria} type="email" inputMode="email" autoComplete="email" value={form.values.email} onChange={(event) => form.set("email")(event.target.value)} />}
        </Field>
        <Field label={t("auth.password")} error={fieldMessage(form.errors.password)}>
          {(aria) => <PasswordInput aria={aria} value={form.values.password} onChange={form.set("password")} autoComplete="current-password" />}
        </Field>
        <div className="auth-options"><span /><Link to="/forgot-password">{t("auth.forgotLink")}</Link></div>
        <button className="auth-submit" type="submit" disabled={mutation.pending} aria-busy={mutation.pending}>{mutation.pending ? t("common.working") : t("auth.loginCta")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="auth-switch">{t("auth.newHere")} <Link to="/signup">{t("auth.createAccount")}</Link></p>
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
  const { signup } = useSession();
  const navigate = useNavigate();
  const { token } = useParams();
  const [inviteInfo, setInviteInfo] = useState(null);
  const [inviteError, setInviteError] = useState(null);
  const [generic, setGeneric] = useState(false);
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
      if (response.status === 201) navigate("/app/onboarding", { replace: true });
      else setGeneric(true);
    } catch (error) {
      if (error.fieldErrors) form.setErrors(error.fieldErrors);
    }
  };
  const strength = form.values.password ? passwordStrength(form.values.password) : null;

  if (invite && inviteError) {
    return <AuthLayout><div className="auth-success"><h1>{t("auth.inviteInvalidTitle")}</h1><span>{t("auth.inviteInvalidBody")}</span><Link className="vc-btn vc-btn-secondary" to="/login">{t("auth.backToLogin")}</Link></div></AuthLayout>;
  }
  if (generic) {
    return <AuthLayout><div className="auth-success"><div><Check size={24} aria-hidden="true" /></div><h1>{t("auth.signupGenericTitle")}</h1><span>{t("auth.signupGenericBody")}</span><Link className="vc-btn vc-btn-primary" to="/login">{t("auth.loginCta")}</Link></div></AuthLayout>;
  }
  return (
    <AuthLayout>
      <form onSubmit={submit} noValidate>
        <p className="auth-kicker">{t("auth.kicker")}</p>
        <h1>{t(invite ? "auth.inviteTitle" : "auth.signupTitle")}</h1>
        <p className="auth-copy">{invite && inviteInfo ? t("auth.inviteCopy", { tenant: inviteInfo.tenantName }) : t("auth.signupCopy")}</p>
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
        <button className="auth-submit" type="submit" disabled={mutation.pending}>{mutation.pending ? t("common.working") : t(invite ? "auth.inviteCta" : "auth.signupCta")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="auth-switch"><Link to="/login">{t("auth.backToLogin")}</Link></p>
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
  if (sent) return <AuthLayout><div className="auth-success" role="status"><div><Check size={24} aria-hidden="true" /></div><h1>{t("auth.forgotSentTitle")}</h1><span>{t("auth.forgotSentBody")}</span><Link className="vc-btn vc-btn-secondary" to="/login">{t("auth.backToLogin")}</Link></div></AuthLayout>;
  return (
    <AuthLayout>
      <form onSubmit={submit} noValidate>
        <p className="auth-kicker">{t("auth.kicker")}</p>
        <h1>{t("auth.forgotTitle")}</h1>
        <p className="auth-copy">{t("auth.forgotCopy")}</p>
        <ErrorBanner error={mutation.error && !Object.keys(mutation.error.fieldErrors ?? {}).length ? mutation.error : null} />
        <Field label={t("auth.email")} error={fieldMessage(form.errors.email)}>
          {(aria) => <input {...aria} type="email" inputMode="email" autoComplete="email" value={form.values.email} onChange={(event) => form.set("email")(event.target.value)} />}
        </Field>
        <button className="auth-submit" type="submit" disabled={mutation.pending}>{mutation.pending ? t("common.working") : t("auth.forgotCta")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="auth-switch"><Link to="/login">{t("auth.backToLogin")}</Link></p>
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
  if (done) return <AuthLayout><div className="auth-success" role="status"><div><Check size={24} aria-hidden="true" /></div><h1>{t("auth.resetDoneTitle")}</h1><Link className="vc-btn vc-btn-primary" to="/login">{t("auth.loginCta")}</Link></div></AuthLayout>;
  return (
    <AuthLayout>
      <form onSubmit={submit} noValidate>
        <p className="auth-kicker">{t("auth.kicker")}</p>
        <h1>{t("auth.resetTitle")}</h1>
        <p className="auth-copy">{t("auth.resetCopy")}</p>
        <ErrorSummary errors={form.errors} labels={{ password: t("auth.newPassword"), confirm: t("auth.confirmPassword"), token: t("auth.resetLink") }} />
        <Field label={t("auth.newPassword")} error={fieldMessage(form.errors.password)}>
          {(aria) => <PasswordInput aria={aria} value={form.values.password} onChange={form.set("password")} autoComplete="new-password" />}
        </Field>
        <Field label={t("auth.confirmPassword")} error={fieldMessage(form.errors.confirm)}>
          {(aria) => <PasswordInput aria={aria} value={form.values.confirm} onChange={form.set("confirm")} autoComplete="new-password" />}
        </Field>
        <button className="auth-submit" type="submit" disabled={mutation.pending}>{mutation.pending ? t("common.working") : t("auth.resetCta")} <ArrowRight size={15} aria-hidden="true" /></button>
        <p className="auth-switch"><Link to="/login">{t("auth.backToLogin")}</Link></p>
      </form>
    </AuthLayout>
  );
}
