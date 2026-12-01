import { useEffect, useState } from "react";
import { getConsent, loadAnalytics, setConsent } from "./analytics.js";

/** Cookie/analytics disclosure (blueprint technical launch checks). Analytics stays off until accepted. */
export function ConsentBanner() {
  const [open, setOpen] = useState(() => getConsent() === null);
  useEffect(() => {
    loadAnalytics();
    const reopen = () => setOpen(true);
    window.addEventListener("vidhwan:cookie-settings", reopen);
    return () => window.removeEventListener("vidhwan:cookie-settings", reopen);
  }, []);
  if (!open) return null;
  const choose = (value) => { setConsent(value); setOpen(false); };
  return (
    <div className="consent-banner" role="region" aria-label="Cookie and analytics choice">
      <p>We use analytics cookies only if you agree, to understand which pages are useful. We never record what you type in forms. <a href="/privacy">Privacy policy</a></p>
      <div>
        <button type="button" className="consent-secondary" onClick={() => choose("denied")}>No thanks</button>
        <button type="button" className="consent-primary" onClick={() => choose("granted")}>Allow analytics</button>
      </div>
    </div>
  );
}
