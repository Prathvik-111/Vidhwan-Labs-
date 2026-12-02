import { useEffect, useMemo, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, BookOpen, Building2, CalendarDays, ChartNoAxesColumn, CircleHelp, ClipboardCheck, Cpu, FileText, Inbox, LayoutDashboard, Lock, LogOut, Menu, Settings, ShieldCheck, UserPlus, UserRound, Users, X } from "lucide-react";
import { useSession, hasUnsavedDrafts } from "../state/session.jsx";
import { useOnline } from "../state/hooks.js";
import { can } from "../../shared/permissions.js";
import { pickText } from "../i18n.js";
import { api } from "../../services/apiClient.js";
import { Button, Dialog, Field, useFieldMessage } from "./ui.jsx";
import { usingMockApi } from "../../services/apiClient.js";
import { NotificationBell } from "./NotificationBell.jsx";

const CORPORATE_URL = import.meta.env.VITE_CORPORATE_URL || "/";

const ADD_PACK = "__add_pack__";

function useNavItems() {
  const { role, manifest, activePackId, learnerPacks } = useSession();
  return useMemo(() => {
    const items = [];
    const learner = role === "learner";
    if (learner && activePackId) {
      items.push(
        { to: "/app", end: true, key: "overview", icon: LayoutDashboard, mobile: true },
        { to: "/app/plan", key: "plan", icon: CalendarDays, mobile: true },
        { to: "/app/assessment", key: "assessments", icon: ClipboardCheck },
        { to: "/app/practice", key: "practice", icon: CircleHelp, mobile: true },
        { to: "/app/progress", key: "progress", icon: ChartNoAxesColumn, mobile: true },
      );
      if (manifest?.activities?.some((activity) => activity.type === "file_review")) items.push({ to: "/app/resume", key: "resume", icon: FileText });
      if (learnerPacks.some((pack) => !pack.activated && pack.status === "published")) {
        items.push({ to: "/app/onboarding?addPack=1", key: "addPack", icon: BookOpen });
      }
    }
    if (can(role, "coach.cohorts.read")) items.push({ to: "/app/coach", key: "coach", icon: Users, mobile: !learner });
    if (can(role, "admin.console")) {
      items.push(
        { to: "/app/admin", end: true, key: "admin", icon: ShieldCheck, mobile: true },
        ...(can(role, "admin.people.manage") ? [{ to: "/app/admin/people", key: "adminPeople", icon: UserPlus }] : []),
        { to: "/app/admin/tenants", key: "adminTenants", icon: Building2 },
        { to: "/app/admin/packs", key: "adminPacks", icon: BookOpen },
        { to: "/app/admin/usage", key: "adminUsage", icon: Cpu, mobile: true },
        ...(can(role, "admin.enquiries.read") ? [{ to: "/app/admin/enquiries", key: "adminEnquiries", icon: Inbox }] : []),
        { to: "/app/admin/audit", key: "adminAudit", icon: ShieldCheck },
      );
    }
    items.push({ to: "/app/profile", key: "profile", icon: UserRound }, { to: "/app/settings", key: "settings", icon: Settings, mobile: true });
    return items;
  }, [role, manifest, activePackId, learnerPacks]);
}

function PinLock({ onUnlock }) {
  const { t } = useTranslation();
  const fieldMessage = useFieldMessage();
  const { logout } = useSession();
  const [pin, setPin] = useState("");
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    setPending(true);
    try {
      await api.post("me/pin/verify", { pin }, { tenant: false });
      onUnlock();
    } catch {
      setError("pin_incorrect");
      setPin("");
    } finally { setPending(false); }
  };
  return (
    <main className="vc-lock" aria-labelledby="lock-title">
      <form onSubmit={submit} className="vc-card">
        <Lock size={26} aria-hidden="true" />
        <h1 id="lock-title">{t("pin.lockedTitle")}</h1>
        <p>{t("pin.lockedBody")}</p>
        <Field label={t("pin.label")} error={fieldMessage(error)}>
          {(aria) => <input {...aria} inputMode="numeric" autoComplete="off" pattern="[0-9]*" maxLength={6} value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))} autoFocus />}
        </Field>
        <Button type="submit" pending={pending} disabled={pin.length < 4}>{t("pin.unlock")}</Button>
        <button type="button" className="vc-link-btn" onClick={logout}>{t("pin.notYou")}</button>
      </form>
    </main>
  );
}

const UNLOCK_KEY = "vidhwan-unlocked";
function readUnlocked() { try { return sessionStorage.getItem(UNLOCK_KEY) === "1"; } catch { return false; } }

export function AppShell() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const { user, memberships, activeTenantId, membership, learnerPacks, activePackId, manifest, role } = session;
  const items = useNavItems();
  const online = useOnline();
  const location = useLocation();
  const navigate = useNavigate();
  const [moreOpen, setMoreOpen] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState(null);
  const [unlocked, setUnlocked] = useState(readUnlocked);

  useEffect(() => { setMoreOpen(false); document.querySelector("[data-page-title]")?.focus?.({ preventScroll: true }); }, [location.pathname]);
  useEffect(() => {
    const textLarge = user?.textSize === "large";
    document.documentElement.classList.toggle("vc-text-large", textLarge);
    return () => document.documentElement.classList.remove("vc-text-large");
  }, [user?.textSize]);

  if (user?.hasPin && !unlocked) return <PinLock onUnlock={() => { try { sessionStorage.setItem(UNLOCK_KEY, "1"); } catch { /* ignore */ } setUnlocked(true); }} />;

  const activated = learnerPacks.filter((pack) => pack.activated);
  const canAddPack = learnerPacks.some((pack) => !pack.activated && pack.status === "published");
  const requestSwitch = (kind, id) => {
    if (hasUnsavedDrafts()) setPendingSwitch({ kind, id });
    else if (kind === "tenant") session.switchTenant(id);
    else session.switchPack(id);
  };
  const confirmSwitch = () => {
    if (pendingSwitch.kind === "tenant") session.switchTenant(pendingSwitch.id);
    else session.switchPack(pendingSwitch.id);
    setPendingSwitch(null);
  };
  const lock = () => { try { sessionStorage.removeItem(UNLOCK_KEY); } catch { /* ignore */ } setUnlocked(false); };
  const mobileItems = items.filter((item) => item.mobile).slice(0, 4);
  const current = items.find((item) => (item.end ? location.pathname === item.to : location.pathname.startsWith(item.to)));
  const crumbKey = current?.key ?? (location.pathname.startsWith("/app/activity") ? "practice" : location.pathname.startsWith("/app/onboarding") ? "overview" : null);
  const initial = (user?.displayName ?? user?.email ?? "?").trim().charAt(0).toUpperCase();
  const accent = manifest?.theme?.accent;

  return (
    <div className="vc-shell" style={accent ? { "--vc-accent": accent } : undefined}>
      <a href="#main" className="vc-skip">{t("common.skipToContent")}</a>
      <aside className="vc-sidebar">
        <a className="vc-wordmark" href="/app" onClick={(event) => { event.preventDefault(); navigate("/app"); }}><span>vidhwan.</span><small>{t("nav.workspace")}</small></a>
        <nav aria-label={t("nav.mainNav")}>
          {items.map((item) => { const { to, end, key, icon: Icon } = item; return (
            <NavLink key={key} to={to} end={end} title={t(`nav.${key}`)} className={({ isActive }) => `${isActive ? "vc-nav-active" : ""} ${mobileItems.includes(item) ? "vc-nav-mobile" : "vc-nav-desktop"}`}>
              <Icon size={18} aria-hidden="true" /><span>{t(`nav.${key}`)}</span>
            </NavLink>
          ); })}
          <button type="button" className="vc-nav-more" aria-expanded={moreOpen} onClick={() => setMoreOpen(true)}><Menu size={17} aria-hidden="true" /><span>{t("nav.more")}</span></button>
        </nav>
        <a className="vc-back" href={CORPORATE_URL}><ArrowLeft size={14} aria-hidden="true" /> {t("nav.corporate")}</a>
      </aside>

      <div className="vc-main-col">
        {!online && <div className="vc-offline-banner" role="status">{t("common.offline")}</div>}
        {usingMockApi && <div className="vc-mock-banner" role="note">{t("common.mockNotice")}</div>}
        <header className="vc-header">
          <span className="vc-breadcrumb">{membership ? membership.tenantName : t("nav.workspace")} / <strong>{crumbKey ? t(`nav.${crumbKey}`) : ""}</strong></span>
          <div className="vc-header-controls">
            {memberships.length > 1 && (
              <label className="vc-switch"><span className="vc-sr">{t("nav.switchTenant")}</span>
                <select value={activeTenantId ?? ""} onChange={(event) => requestSwitch("tenant", event.target.value)}>
                  {memberships.map((item) => <option key={item.tenantId} value={item.tenantId}>{item.tenantName}</option>)}
                </select>
              </label>
            )}
            {role === "learner" && activated.length > 0 && (activated.length > 1 || canAddPack) && (
              <label className="vc-switch"><span className="vc-sr">{t("nav.switchPack")}</span>
                <select value={activePackId ?? ""} onChange={(event) => (event.target.value === ADD_PACK ? navigate("/app/onboarding?addPack=1") : requestSwitch("pack", event.target.value))}>
                  {activated.map((pack) => <option key={pack.packId} value={pack.packId}>{pickText(pack.displayName, i18n.language)}</option>)}
                  {canAddPack && <option value={ADD_PACK}>+ {t("nav.addPack")}</option>}
                </select>
              </label>
            )}
            <NotificationBell />
            {user?.hasPin && <button type="button" className="vc-icon-btn" onClick={lock} aria-label={t("pin.lockNow")} title={t("pin.lockNow")}><Lock size={16} /></button>}
            <span className="vc-user" data-initial={initial}><small>{user?.displayName ?? user?.email}</small></span>
            <button type="button" className="vc-icon-btn" onClick={session.logout} aria-label={t("common.signOut")} title={t("common.signOut")}><LogOut size={16} /></button>
          </div>
        </header>
        <main id="main" className="vc-main">
          <Outlet />
        </main>
      </div>

      {moreOpen && (
        <div className="vc-sheet-backdrop" role="presentation" onClick={() => setMoreOpen(false)}>
          <nav className="vc-sheet" aria-label={t("nav.more")} onClick={(event) => event.stopPropagation()}>
            <div className="vc-sheet-head"><strong>{t("nav.more")}</strong><button type="button" className="vc-icon-btn" onClick={() => setMoreOpen(false)} aria-label={t("common.close")}><X size={17} /></button></div>
            {items.filter((item) => !mobileItems.includes(item)).map(({ to, end, key, icon: Icon }) => <NavLink key={key} to={to} end={end}><Icon size={17} aria-hidden="true" />{t(`nav.${key}`)}</NavLink>)}
            <a href={CORPORATE_URL}><ArrowLeft size={17} aria-hidden="true" />{t("nav.corporate")}</a>
          </nav>
        </div>
      )}

      <Dialog open={Boolean(pendingSwitch)} title={t("nav.unsavedTitle")} onClose={() => setPendingSwitch(null)}
        footer={<><Button variant="ghost" onClick={() => setPendingSwitch(null)}>{t("common.cancel")}</Button><Button onClick={confirmSwitch}>{t("nav.unsavedConfirm")}</Button></>}>
        <p>{t("nav.unsavedBody")}</p>
      </Dialog>
      <style>{`.vc-shell .vc-sidebar nav{--vc-mobile-count:${mobileItems.length + 1}}`}</style>
    </div>
  );
}
