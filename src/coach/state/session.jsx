import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError, clearAccessToken, clearApiState, setApiContext, setUnauthenticatedHandler } from "../../services/apiClient.js";
import { applyLocale, chosenLocaleThisSession, forgetChosenLocale } from "../i18n.js";

const SessionContext = createContext(null);
const PREF_KEY = "vidhwan-active-context"; // non-sensitive UI preference (tenant/pack selection only)

function readPref() {
  try { return JSON.parse(localStorage.getItem(PREF_KEY) ?? "{}"); } catch { return {}; }
}
function writePref(value) {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

// Unsaved-draft registry: AppShell asks before a tenant switch would discard work (contract §9).
const drafts = new Set();
export function useUnsavedDraft(active, id) {
  useEffect(() => {
    if (!active) return undefined;
    drafts.add(id);
    return () => drafts.delete(id);
  }, [active, id]);
}
export const hasUnsavedDrafts = () => drafts.size > 0;

export function SessionProvider({ children }) {
  const navigate = useNavigate();
  const [state, setState] = useState({ status: "loading", user: null, memberships: [], deletionRequest: null });
  const [activeTenantId, setActiveTenantId] = useState(null);
  const [activePackId, setActivePackId] = useState(null);
  const [learnerPacks, setLearnerPacks] = useState([]);
  const [manifest, setManifest] = useState(null);
  const [packsLoaded, setPacksLoaded] = useState(false);
  const loadingRef = useRef(0);

  const statusRef = useRef(state.status);
  statusRef.current = state.status;
  const membership = state.memberships.find((item) => item.tenantId === activeTenantId) ?? null;
  const role = membership?.role ?? null;

  const signOutLocally = useCallback((reason = null) => {
    clearAccessToken();
    clearApiState();
    drafts.clear();
    statusRef.current = "anonymous";
    setState({ status: "anonymous", user: null, memberships: [], deletionRequest: null, signOutReason: reason });
    setActiveTenantId(null);
    setActivePackId(null);
    setLearnerPacks([]);
    setManifest(null);
    navigate(reason ? `/login?reason=${reason}` : "/login", { replace: true });
  }, [navigate]);

  // Only a session that was signed in can "expire"; anonymous bootstrap 401s are expected.
  useEffect(() => { setUnauthenticatedHandler(() => { if (statusRef.current === "ready") signOutLocally("session_expired"); }); }, [signOutLocally]);

  const acceptMe = useCallback((data) => {
    const pref = readPref();
    const tenantId = data.memberships.some((item) => item.tenantId === pref.tenantId) ? pref.tenantId : data.memberships[0]?.tenantId ?? null;
    setState({ status: "ready", user: data.user, memberships: data.memberships, deletionRequest: data.deletionRequest ?? null });
    setActiveTenantId(tenantId);
    applyLocale(data.user.preferredLanguage);
  }, []);

  const loadMe = useCallback(async () => {
    try {
      const { data } = await api.get("me", { tenant: false, notifyUnauthenticated: false });
      acceptMe(data);
      return data;
    } catch (error) {
      if (error?.code === "ABORTED") return null;
      if (error instanceof ApiError && error.status === 401) setState({ status: "anonymous", user: null, memberships: [], deletionRequest: null });
      else setState((current) => ({ ...current, status: "error", error }));
      return null;
    }
  }, [acceptMe]);

  useEffect(() => { loadMe(); }, [loadMe]);

  // Learner packs for the active tenant.
  const loadPacks = useCallback(async (tenantId) => {
    if (!tenantId) return;
    const token = ++loadingRef.current;
    setPacksLoaded(false);
    setApiContext({ tenantId, packId: null });
    try {
      const { data } = await api.get(`tenants/${tenantId}/packs`);
      if (token !== loadingRef.current) return;
      setLearnerPacks(data);
      const pref = readPref();
      const activated = data.filter((pack) => pack.activated);
      const chosen = activated.find((pack) => pack.packId === pref.packId) ?? activated[0] ?? null;
      setApiContext({ tenantId, packId: chosen?.packId ?? null }); // before child pages mount and fetch
      setActivePackId(chosen?.packId ?? null);
    } catch {
      if (token === loadingRef.current) setLearnerPacks([]);
    } finally {
      if (token === loadingRef.current) setPacksLoaded(true);
    }
  }, []);

  useEffect(() => { if (state.status === "ready" && activeTenantId) loadPacks(activeTenantId); }, [state.status, activeTenantId, loadPacks]);

  // Manifest projection for the active pack (never trusted from a stale cache after activation).
  useEffect(() => {
    if (!activeTenantId) return;
    setApiContext({ tenantId: activeTenantId, packId: activePackId });
    writePref({ tenantId: activeTenantId, packId: activePackId });
    setManifest(null);
    if (!activePackId) return;
    let cancelled = false;
    api.get(`packs/${activePackId}/manifest`).then(({ data }) => { if (!cancelled) setManifest(data); }).catch(() => { if (!cancelled) setManifest(null); });
    return () => { cancelled = true; };
  }, [activeTenantId, activePackId]);

  // Locale fallback order: user → pack default → English (contract §3).
  useEffect(() => { applyLocale(state.user?.preferredLanguage ?? chosenLocaleThisSession() ?? manifest?.defaultLanguage ?? "en"); }, [state.user?.preferredLanguage, manifest?.defaultLanguage]);

  const value = useMemo(() => ({
    ...state, role, membership, activeTenantId, activePackId, learnerPacks, manifest, packsLoaded,
    // The sign-in response carries a token and a summary; the full profile (onboarding state, PIN, text size)
    // always comes from /me so a fresh sign-in and a page reload see exactly the same user.
    async login(email, password) {
      const { data } = await api.post("auth/login", { email, password }, { tenant: false });
      clearApiState();
      return (await loadMe()) ?? data;
    },
    async loginWithCode(email, code) {
      const { data } = await api.post("auth/otp/verify", { email, code }, { tenant: false });
      clearApiState();
      return (await loadMe()) ?? data;
    },
    /** Signup never starts a session: the account must confirm its email first (status "verification_required"),
     *  or, for an invite pinned to this address, sign in (status "registered"). */
    async signup(payload) {
      const response = await api.post("auth/signup", payload, { tenant: false });
      if (response.data?.user) { clearApiState(); acceptMe(response.data); }
      return response;
    },
    async logout() {
      forgetChosenLocale();
      try { await api.post("auth/logout", undefined, { tenant: false }); } catch { /* sign out locally regardless */ }
      signOutLocally();
    },
    signOutLocally,
    refreshMe: loadMe,
    reloadPacks: () => loadPacks(activeTenantId),
    setUser(user) { setState((current) => ({ ...current, user })); },
    switchTenant(tenantId) {
      if (tenantId === activeTenantId) return;
      drafts.clear();
      setActivePackId(null);
      setManifest(null);
      setActiveTenantId(tenantId);
      navigate("/app", { replace: true });
    },
    switchPack(packId) {
      if (packId === activePackId) return;
      drafts.clear();
      setApiContext({ tenantId: activeTenantId, packId });
      setActivePackId(packId);
    },
  }), [state, role, membership, activeTenantId, activePackId, learnerPacks, manifest, packsLoaded, acceptMe, signOutLocally, loadMe, loadPacks, navigate]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside SessionProvider");
  return value;
}
