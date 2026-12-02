import { Navigate, Route, Routes } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useTranslation } from "react-i18next";
import "./i18n.js";
import "./theme.css";
import { SessionProvider, useSession } from "./state/session.jsx";
import { AppShell } from "./components/AppShell.jsx";
import { NotFoundView, RequireAuth, RequireLearner, RequirePermission, useHomePath } from "./components/Guards.jsx";
import { ForgotPasswordPage, LoginPage, ResetPasswordPage, SignupPage, CodeLoginPage, VerifyEmailPage } from "./pages/AuthPages.jsx";
import { OnboardingPage } from "./pages/Onboarding.jsx";
import { HomePage, PlanPage, PracticePage, ProgressPage } from "./pages/LearnerPages.jsx";
import { AssessmentListPage, AssessmentPage } from "./pages/AssessmentPages.jsx";
import { ActivityPage } from "./pages/ActivityPages.jsx";
import { ProfilePage, ResumePage, SettingsPage } from "./pages/AccountPages.jsx";
import { AdminAuditPage, AdminOverviewPage, AdminPacksPage, AdminPeoplePage, AdminEnquiriesPage, AdminTenantsPage, AdminUsagePage, CoachDashboardPage } from "./pages/StaffPages.jsx";
import { useDocumentTitle } from "./state/hooks.js";

function AppIndex() {
  const { role, user } = useSession();
  const home = useHomePath();
  if (!user.onboardingComplete) return <Navigate to="/app/onboarding" replace />;
  if (role !== "learner") return <Navigate to={home} replace />;
  return <RequireLearner><HomePage /></RequireLearner>;
}

const learner = (element) => <RequireLearner>{element}</RequireLearner>;

export function CoachLegalPage({ terms = false }) {
  const { t } = useTranslation();
  useDocumentTitle(t(terms ? "legal.termsTitle" : "legal.privacyTitle"));
  const sections = terms ? ["use", "ai", "accounts", "changes"] : ["collect", "use", "ai", "minors", "retention", "rights"];
  return (
    <main className="vc-legal">
      <a className="vc-auth-brand" href="/login"><span>vidhwan.</span><small>{t("auth.brandTag")}</small></a>
      <article className="vc-legal-copy">
        <p className="vc-legal-updated">{t("legal.draftNotice")}</p>
        <h1>{t(terms ? "legal.termsTitle" : "legal.privacyTitle")}</h1>
        {sections.map((key) => (
          <section key={key}><h2>{t(`legal.${terms ? "terms" : "privacy"}.${key}.title`)}</h2><p>{t(`legal.${terms ? "terms" : "privacy"}.${key}.body`)}</p></section>
        ))}
      </article>
    </main>
  );
}

/** Coach PWA routes. Mounted at the root of the coach target, or alongside the corporate site. */
export default function CoachApp() {
  return (
    <SessionProvider>
      <Helmet><meta name="robots" content="noindex, nofollow" /></Helmet>
      <div className="vc-app">
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/login/code" element={<CodeLoginPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/invite/:token" element={<SignupPage invite />} />
        <Route path="/legal/privacy" element={<CoachLegalPage />} />
        <Route path="/legal/terms" element={<CoachLegalPage terms />} />
        <Route path="/app" element={<RequireAuth><AppShell /></RequireAuth>}>
          <Route index element={<AppIndex />} />
          <Route path="onboarding" element={<OnboardingPage />} />
          <Route path="plan" element={learner(<PlanPage />)} />
          <Route path="assessment" element={learner(<AssessmentListPage />)} />
          <Route path="assessments" element={<Navigate to="/app/assessment" replace />} />
          <Route path="assessment/:id" element={learner(<AssessmentPage />)} />
          <Route path="practice" element={learner(<PracticePage />)} />
          <Route path="activity/:type/:sessionId" element={learner(<ActivityPage />)} />
          <Route path="progress" element={learner(<ProgressPage />)} />
          <Route path="resume" element={learner(<ResumePage />)} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="coach" element={<RequirePermission permission="coach.cohorts.read"><CoachDashboardPage /></RequirePermission>} />
          <Route path="admin" element={<RequirePermission permission="admin.console"><AdminOverviewPage /></RequirePermission>} />
          <Route path="admin/people" element={<RequirePermission permission="admin.people.manage"><AdminPeoplePage /></RequirePermission>} />
          <Route path="admin/tenants" element={<RequirePermission permission="admin.tenants.read"><AdminTenantsPage /></RequirePermission>} />
          <Route path="admin/packs" element={<RequirePermission permission="admin.packs.read"><AdminPacksPage /></RequirePermission>} />
          <Route path="admin/usage" element={<RequirePermission permission="admin.usage.read"><AdminUsagePage /></RequirePermission>} />
          <Route path="admin/enquiries" element={<RequirePermission permission="admin.enquiries.read"><AdminEnquiriesPage /></RequirePermission>} />
          <Route path="admin/audit" element={<RequirePermission permission="admin.audit.read"><AdminAuditPage /></RequirePermission>} />
          <Route path="*" element={<NotFoundView />} />
        </Route>
        <Route path="*" element={<Navigate to="/app" replace />} />
      </Routes>
      </div>
    </SessionProvider>
  );
}
