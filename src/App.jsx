import { lazy, Suspense, useEffect } from "react";
import { useLocation } from "react-router-dom";

// Build-time target (vite.config.js): "corporate" | "coach" | "all". Using the compile-time
// constant lets the bundler drop the other app entirely from each deployable.
const TARGET = typeof __APP_TARGET__ === "undefined" ? "all" : __APP_TARGET__;
const COACH_APP_URL = (import.meta.env.VITE_COACH_APP_URL || "").replace(/\/+$/, "");

const CoachApp = TARGET !== "corporate" ? lazy(() => import("./coach/CoachApp.jsx")) : null;
const CorporateApp = TARGET !== "coach" ? lazy(() => import("./corporate/CorporateApp.jsx")) : null;

export const COACH_PATHS = /^\/(app|login|signup|forgot-password|reset-password|verify-email|invite|legal)(\/|$)/;

function ExternalRedirect({ to }) {
  useEffect(() => { window.location.replace(to); }, [to]);
  return null;
}

function Fallback() {
  return <div className="app-fallback" role="status" aria-label="Loading" />;
}

export default function App() {
  const { pathname, search } = useLocation();
  const isCoachPath = COACH_PATHS.test(pathname);

  if (TARGET === "coach") return <Suspense fallback={<Fallback />}><CoachApp /></Suspense>;
  if (TARGET === "corporate") {
    if (isCoachPath && COACH_APP_URL) return <ExternalRedirect to={`${COACH_APP_URL}${pathname}${search}`} />;
    return <Suspense fallback={<Fallback />}><CorporateApp /></Suspense>;
  }
  return <Suspense fallback={<Fallback />}>{isCoachPath ? <CoachApp /> : <CorporateApp />}</Suspense>;
}
