// Consent-gated GA4 for the corporate site only (contract §7, §13). Nothing loads until the
// visitor accepts. Events never include enquiry text, email, phone or other identifiers.

const CONSENT_KEY = "vidhwan-analytics-consent"; // "granted" | "denied" — a UI preference, not a credential
const MEASUREMENT_ID = import.meta.env.VITE_GA_MEASUREMENT_ID;
const ALLOWED_EVENTS = new Set(["cta_click", "enquiry_submit_success", "outbound_coach_app", "article_engagement", "page_view"]);
const ALLOWED_PARAMS = new Set(["cta", "location", "action", "slug", "enquiry_type", "page_path"]);
let loaded = false;

export function getConsent() {
  try { return localStorage.getItem(CONSENT_KEY); } catch { return null; }
}

export function setConsent(value) {
  try { localStorage.setItem(CONSENT_KEY, value); } catch { /* storage blocked: treat as session-only */ }
  if (value === "granted") loadAnalytics();
  if (value === "denied" && typeof window !== "undefined" && window.gtag) window.gtag("consent", "update", { analytics_storage: "denied" });
}

function validMeasurementId() {
  return typeof MEASUREMENT_ID === "string" && /^G-[A-Z0-9]{6,}$/.test(MEASUREMENT_ID) && MEASUREMENT_ID !== "G-XXXXXXXXXX";
}

export function loadAnalytics() {
  if (loaded || typeof window === "undefined" || getConsent() !== "granted" || !validMeasurementId()) return;
  loaded = true;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() { window.dataLayer.push(arguments); };
  window.gtag("consent", "default", { analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
  window.gtag("js", new Date());
  window.gtag("config", MEASUREMENT_ID, { anonymize_ip: true, send_page_view: false });
  const load = () => {
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
    document.head.appendChild(script);
  };
  // Deferred so analytics never competes with first render on slow connections.
  if ("requestIdleCallback" in window) window.requestIdleCallback(load, { timeout: 4000 }); else setTimeout(load, 2500);
}

export function trackCorporateEvent(name, params = {}) {
  if (!ALLOWED_EVENTS.has(name) || getConsent() !== "granted" || typeof window === "undefined" || !window.gtag) return;
  const safe = Object.fromEntries(Object.entries(params).filter(([key, value]) => ALLOWED_PARAMS.has(key) && typeof value === "string" && value.length < 100));
  window.gtag("event", name, safe);
}

export function trackPageView(path) {
  trackCorporateEvent("page_view", { page_path: path });
}
