import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Bell, BookOpen, ClipboardCheck, Inbox, UserPlus, Users } from "lucide-react";
import { api } from "../../services/apiClient.js";
import { formatDateTime } from "../../shared/date.js";

const POLL_MS = 60_000;
const ICONS = { enquiry_received: Inbox, member_joined: UserPlus, joined_organisation: Users, plan_ready: BookOpen, results_ready: ClipboardCheck };

/** Header bell: the signed-in person's notifications (learners, coaches and admins alike). */
export function NotificationBell() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [items, setItems] = useState(null);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const wrap = useRef(null);

  const load = useCallback(async () => {
    try {
      const { data, meta } = await api.get("notifications", { query: { limit: 20 } });
      setItems(data ?? []); setUnread(meta?.unreadCount ?? 0); setFailed(false);
    } catch (error) {
      // Switching workspace or pack cancels in-flight requests on purpose: just ask again.
      if (error?.code === "ABORTED") setTimeout(() => loadRef.current?.(), 400);
      else setFailed(true);
    }
  }, []);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") load(); }, POLL_MS);
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [load]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => { if (wrap.current && !wrap.current.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const openItem = async (item) => {
    setOpen(false);
    if (!item.read) {
      setItems((current) => current.map((row) => (row.id === item.id ? { ...row, read: true } : row)));
      setUnread((count) => Math.max(0, count - 1));
      api.post(`notifications/${item.id}/read`, {}).catch(() => {});
    }
    if (item.link) navigate(item.link);
  };
  const readAll = async () => {
    setItems((current) => current?.map((row) => ({ ...row, read: true })) ?? current);
    setUnread(0);
    try { await api.post("notifications/read-all", {}); } catch { load(); }
  };

  const label = unread ? t("notifications.labelUnread", { count: unread }) : t("notifications.label");
  return (
    <div className="vc-notify" ref={wrap}>
      <button type="button" className="vc-icon-btn vc-notify-btn" aria-label={label} title={label} aria-expanded={open} aria-haspopup="dialog"
        onClick={() => { setOpen((value) => !value); if (!open) load(); }}>
        <Bell size={16} aria-hidden="true" />
        {unread > 0 && <span className="vc-notify-badge" aria-hidden="true">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {open && (
        <div className="vc-notify-panel" role="dialog" aria-label={t("notifications.title")}>
          <div className="vc-notify-head">
            <strong>{t("notifications.title")}</strong>
            {unread > 0 && <button type="button" className="vc-link-btn" onClick={readAll}>{t("notifications.markAll")}</button>}
          </div>
          {failed && !items ? <p className="vc-hint vc-notify-empty">{t("notifications.failed")}</p>
            : !items ? <p className="vc-hint vc-notify-empty">{t("common.loading")}</p>
              : items.length === 0 ? <p className="vc-hint vc-notify-empty">{t("notifications.empty")}</p> : (
                <ul className="vc-notify-list">
                  {items.map((item) => {
                    const Icon = ICONS[item.kind] ?? Bell;
                    return (
                      <li key={item.id}>
                        <button type="button" className={`vc-notify-item ${item.read ? "" : "unread"}`} onClick={() => openItem(item)}>
                          <span className="vc-notify-icon"><Icon size={16} aria-hidden="true" /></span>
                          <span className="vc-notify-text">
                            <strong>{item.title}</strong>
                            {item.body && <span>{item.body}</span>}
                            <small>{formatDateTime(item.createdAt, i18n.language)}</small>
                          </span>
                          {!item.read && <span className="vc-notify-dot" aria-label={t("notifications.unread")} />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
        </div>
      )}
    </div>
  );
}
