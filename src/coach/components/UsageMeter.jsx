// Informational remaining-use display (contract §9 UsageMeter). Shows only this learner's own
// quota projection from the API; it never predicts or reveals other learners' usage.
import { useTranslation } from "react-i18next";
import { useApiQuery } from "../state/hooks.js";
import { ProgressBar } from "./ui.jsx";

export function UsageMeter({ packId, features, compact = false }) {
  const { t, i18n } = useTranslation();
  const { data } = useApiQuery(`usage:${packId}`, "usage/me", { query: { packId }, enabled: Boolean(packId) });
  if (!data) return null;
  const counters = data.counters.filter((counter) => !features || features.includes(counter.feature));
  if (!counters.length) return null;
  const resets = new Date(data.resetsAt).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" });
  return (
    <div className={`vc-usage ${compact ? "vc-usage-compact" : ""}`} aria-label={t("usage.title")}>
      {!compact && <p className="vc-usage-title">{t("usage.title")}</p>}
      {data.restriction && <p className="vc-usage-restricted">{t("usage.restricted")}</p>}
      <ul>
        {counters.map((counter) => (
          <li key={counter.feature}>
            <span>{t(`usage.feature.${counter.feature}`, { defaultValue: counter.feature })}</span>
            <strong>{t("usage.remaining", { remaining: counter.remaining, limit: counter.limit })}</strong>
            {!compact && <ProgressBar value={(counter.remaining / Math.max(1, counter.limit)) * 100} label={t(`usage.feature.${counter.feature}`, { defaultValue: counter.feature })} />}
          </li>
        ))}
      </ul>
      <p className="vc-hint">{t("usage.resets", { time: resets })}</p>
    </div>
  );
}
