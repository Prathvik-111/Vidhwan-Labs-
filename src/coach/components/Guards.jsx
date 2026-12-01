// Route guards. These hide screens the role cannot use; the API independently enforces every
// permission (contract §2: "hiding alone is not authorization").
import { Navigate, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ShieldAlert, SearchX } from "lucide-react";
import { useSession } from "../state/session.jsx";
import { can } from "../../shared/permissions.js";
import { Button, Skeleton } from "./ui.jsx";

export function RequireAuth({ children }) {
  const { status, error, refreshMe, signOutReason } = useSession();
  const location = useLocation();
  const { t } = useTranslation();
  if (status === "loading") return <div className="vc-center"><Skeleton lines={4} /></div>;
  if (status === "anonymous") return <Navigate to={signOutReason ? `/login?reason=${signOutReason}` : `/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (status === "error") {
    return (
      <div className="vc-center"><div className="vc-empty"><strong>{t(`errors.${error?.code ?? "INTERNAL_ERROR"}`, { defaultValue: t("errors.INTERNAL_ERROR") })}</strong><Button onClick={refreshMe}>{t("common.retry")}</Button></div></div>
    );
  }
  return children;
}

export function RequirePermission({ permission, children }) {
  const { role } = useSession();
  if (!can(role, permission)) return <AccessDenied />;
  return children;
}

/** Learner screens need a finished profile and an activated pack. */
export function RequireLearner({ children }) {
  const { role, user, packsLoaded, activePackId } = useSession();
  if (role !== "learner") return <AccessDenied />;
  if (!packsLoaded) return <div className="generic-platform"><Skeleton lines={5} /></div>;
  if (!user.onboardingComplete || !activePackId) return <Navigate to="/app/onboarding" replace />;
  return children;
}

export function AccessDenied() {
  const { t } = useTranslation();
  return (
    <div className="generic-platform"><div className="vc-empty vc-empty-large" role="alert">
      <ShieldAlert size={30} aria-hidden="true" />
      <h1 tabIndex={-1} data-page-title>{t("errors.accessDeniedTitle")}</h1>
      <p>{t("errors.accessDeniedBody")}</p>
      <a className="vc-btn vc-btn-secondary" href="/app">{t("common.backHome")}</a>
    </div></div>
  );
}

export function NotFoundView() {
  const { t } = useTranslation();
  return (
    <div className="generic-platform"><div className="vc-empty vc-empty-large">
      <SearchX size={30} aria-hidden="true" />
      <h1 tabIndex={-1} data-page-title>{t("errors.notFoundTitle")}</h1>
      <p>{t("errors.notFoundBody")}</p>
      <a className="vc-btn vc-btn-secondary" href="/app">{t("common.backHome")}</a>
    </div></div>
  );
}

/** Map an ApiError from a page-level fetch to the safe page (403/404 never reveal data). */
export function PageError({ error, onRetry }) {
  const { t } = useTranslation();
  if (!error) return null;
  if (error.status === 403) return <AccessDenied />;
  if (error.status === 404) return <NotFoundView />;
  return (
    <div className="generic-platform"><div className="vc-empty vc-empty-large" role="alert">
      <h1 tabIndex={-1} data-page-title>{t(`errors.${error.code}`, { defaultValue: t("errors.INTERNAL_ERROR") })}</h1>
      {error.requestId && <p className="vc-ref">{t("common.requestRef", { id: error.requestId })}</p>}
      {onRetry && <Button onClick={onRetry}>{t("common.retry")}</Button>}
    </div></div>
  );
}

export function useHomePath() {
  const { role } = useSession();
  if (can(role, "admin.console") && role !== "tenant_admin") return "/app/admin";
  if (role === "tenant_admin") return "/app/admin";
  if (role === "coach") return "/app/coach";
  return "/app";
}
