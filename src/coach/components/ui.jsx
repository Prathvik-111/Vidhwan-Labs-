import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CircleCheck, Info, Loader2, WifiOff, X } from "lucide-react";
import { useCountdown } from "../state/hooks.js";

export function PageHeader({ kicker, title, children }) {
  return (
    <div className="platform-welcome vc-page-header">
      <div>{kicker && <p>{kicker}</p>}<h1 tabIndex={-1} data-page-title>{title}</h1></div>
      {children && <div className="vc-header-actions">{children}</div>}
    </div>
  );
}

export function Card({ kicker, title, children, className = "", actions, as: Tag = "section", ...rest }) {
  return (
    <Tag className={`platform-card vc-card ${className}`} {...rest}>
      {(kicker || title || actions) && <div className="platform-card-heading"><div>{kicker && <span>{kicker}</span>}{title && <h2>{title}</h2>}</div>{actions}</div>}
      {children}
    </Tag>
  );
}

export function Button({ variant = "primary", pending = false, children, className = "", ...rest }) {
  const { t } = useTranslation();
  return (
    <button type="button" className={`vc-btn vc-btn-${variant} ${className}`} aria-busy={pending || undefined} disabled={pending || rest.disabled} {...rest}>
      {pending && <Loader2 size={15} className="vc-spin" aria-hidden="true" />}
      <span>{pending ? t("common.working") : children}</span>
    </button>
  );
}

/** Translate an API field error code. */
export function useFieldMessage() {
  const { t } = useTranslation();
  return (code) => (code ? t(`errors.field.${code}`, { defaultValue: t("errors.field.invalid") }) : null);
}

export function Field({ label, hint, error, children, id: givenId, optional = false, counter }) {
  const generated = useId();
  const id = givenId ?? generated;
  const { t } = useTranslation();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`, counter && `${id}-counter`].filter(Boolean).join(" ") || undefined;
  return (
    <div className={`vc-field ${error ? "vc-field-error" : ""}`}>
      <label htmlFor={id}>{label}{optional && <span className="vc-optional"> {t("common.optional")}</span>}</label>
      {hint && <p id={`${id}-hint`} className="vc-hint">{hint}</p>}
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      <div className="vc-field-foot">
        {error ? <p id={`${id}-error`} className="vc-error-text" role="alert">{error}</p> : <span />}
        {counter && <span id={`${id}-counter`} className="vc-counter" aria-live="polite">{counter}</span>}
      </div>
    </div>
  );
}

/** Error summary that receives focus after a failed submit (accessibility, contract §11). */
export function ErrorSummary({ errors, labels }) {
  const ref = useRef(null);
  const { t } = useTranslation();
  const fieldMessage = useFieldMessage();
  const entries = Object.entries(errors ?? {}).filter(([, value]) => value);
  useEffect(() => { if (entries.length) ref.current?.focus(); }, [entries.length]);
  if (!entries.length) return null;
  return (
    <div className="vc-error-summary" role="alert" tabIndex={-1} ref={ref}>
      <strong>{t("errors.summaryTitle", { count: entries.length })}</strong>
      <ul>{entries.map(([key, code]) => <li key={key}>{labels?.[key] ?? key}: {fieldMessage(code)}</li>)}</ul>
    </div>
  );
}

/** Banner for an ApiError: translated by code, never by server text; shows request id + Retry-After. */
export function ErrorBanner({ error, onRetry, onDismiss }) {
  const { t } = useTranslation();
  const retryAfter = useCountdown(error?.retryAfter ?? 0);
  if (!error) return null;
  const code = error.code ?? "INTERNAL_ERROR";
  const offline = code === "NETWORK_ERROR";
  return (
    <div className={`vc-banner ${offline ? "vc-banner-warn" : "vc-banner-error"}`} role="alert">
      {offline ? <WifiOff size={17} aria-hidden="true" /> : <AlertTriangle size={17} aria-hidden="true" />}
      <div>
        <strong>{t(`errors.${code}`, { defaultValue: t("errors.INTERNAL_ERROR") })}</strong>
        {retryAfter > 0 && <p>{t("errors.retryIn", { seconds: retryAfter })}</p>}
        {error.details?.remaining === 0 && error.details?.limit && <p>{t("errors.limitDetail", { limit: error.details.limit })}</p>}
        {error.requestId && <p className="vc-ref">{t("common.requestRef", { id: error.requestId })}</p>}
      </div>
      <div className="vc-banner-actions">
        {onRetry && <button type="button" className="vc-btn vc-btn-ghost" disabled={retryAfter > 0} onClick={onRetry}>{t("common.retry")}</button>}
        {onDismiss && <button type="button" className="vc-icon-btn" aria-label={t("common.close")} onClick={onDismiss}><X size={16} /></button>}
      </div>
    </div>
  );
}

export function Notice({ tone = "info", children }) {
  const Icon = tone === "success" ? CircleCheck : tone === "warn" ? AlertTriangle : Info;
  return <div className={`vc-banner vc-banner-${tone}`} role={tone === "success" ? "status" : undefined}><Icon size={17} aria-hidden="true" /><div>{children}</div></div>;
}

export function Skeleton({ lines = 3, label }) {
  const { t } = useTranslation();
  return (
    <div className="vc-skeleton" role="status" aria-label={label ?? t("common.loading")}>
      {Array.from({ length: lines }, (_, index) => <span key={index} style={{ width: `${90 - index * 12}%` }} />)}
    </div>
  );
}

export function ConfidenceBadge({ confidence }) {
  const { t } = useTranslation();
  if (!confidence) return null;
  return <span className={`vc-badge vc-badge-${confidence}`}>{t(`confidence.${confidence}`)}</span>;
}

export function StatusPill({ status, children }) {
  return <span className={`vc-pill vc-pill-${status}`}>{children}</span>;
}

export function EmptyState({ title, children, action }) {
  return <div className="vc-empty"><strong>{title}</strong>{children && <p>{children}</p>}{action}</div>;
}

/** Accessible modal dialog with focus trap-lite and Escape to close. */
export function Dialog({ open, title, children, onClose, footer }) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    ref.current?.focus();
    const onKey = (event) => { if (event.key === "Escape") onClose?.(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previous?.focus?.(); };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="vc-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <div className="vc-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={ref}>
        <h2 id={titleId}>{title}</h2>
        <div className="vc-dialog-body">{children}</div>
        {footer && <div className="vc-dialog-footer">{footer}</div>}
      </div>
    </div>
  );
}

export function ProgressBar({ value, label, color }) {
  const clamped = Math.max(0, Math.min(100, Math.round(value ?? 0)));
  return (
    <div className="vc-progress" role="progressbar" aria-valuenow={clamped} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <i style={{ width: `${clamped}%`, background: color }} />
    </div>
  );
}
