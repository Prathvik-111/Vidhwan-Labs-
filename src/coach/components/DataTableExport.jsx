// Server-generated export (contract §9 DataTableExport): the browser only requests the export
// and polls for a short-lived download link; it never aggregates full tenant data in memory.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { api } from "../../services/apiClient.js";
import { Button, ErrorBanner } from "./ui.jsx";

export function DataTableExport({ endpoint, body, label, allowed = true }) {
  const { t } = useTranslation();
  const [job, setJob] = useState(null);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!job || job.status !== "processing") return undefined;
    const timer = setTimeout(async () => {
      try { setJob((await api.get(`exports/${job.id}`)).data); } catch (caught) { setError(caught); }
    }, 700);
    return () => clearTimeout(timer);
  }, [job]);

  if (!allowed) return null;
  const request = async () => {
    setPending(true);
    setError(null);
    try { setJob((await api.post(endpoint, body)).data.export); } catch (caught) { setError(caught); } finally { setPending(false); }
  };
  return (
    <div className="vc-export">
      <Button variant="secondary" onClick={request} pending={pending || job?.status === "processing"}><Download size={14} aria-hidden="true" /> {label ?? t("export.request")}</Button>
      {job?.status === "processing" && <span className="vc-hint" role="status">{t("export.preparing")}</span>}
      {job?.status === "ready" && <a className="vc-link" href={job.downloadUrl} download={job.fileName}>{t("export.download", { file: job.fileName })}</a>}
      <ErrorBanner error={error} onDismiss={() => setError(null)} />
    </div>
  );
}
