// Renders manifest-declared profile fields (contract §9 ManifestRenderer). Unknown component or
// field types FAIL CLOSED: nothing is rendered and a configuration error is reported.
import { useTranslation } from "react-i18next";
import { Field, Notice, useFieldMessage } from "./ui.jsx";
import { pickText } from "../i18n.js";
import { reportError } from "../../services/observability.js";

const SUPPORTED = new Set(["text", "select", "number"]);

export function validateFieldDefinitions(fields) {
  const problems = [];
  for (const field of fields ?? []) {
    if (!field?.key || !SUPPORTED.has(field.type)) problems.push(field?.key ?? "unknown");
    if (field?.type === "select" && !Array.isArray(field.options)) problems.push(field.key);
  }
  return problems;
}

export function ManifestRenderer({ fields, values, onChange, errors = {}, language, packDefault }) {
  const { t } = useTranslation();
  const fieldMessage = useFieldMessage();
  const problems = validateFieldDefinitions(fields);
  if (problems.length) {
    reportError({ code: "MANIFEST_CONFIGURATION_ERROR" });
    return <Notice tone="warn"><strong>{t("manifest.configError")}</strong><p>{t("manifest.configErrorBody")}</p></Notice>;
  }
  return (
    <div className="vc-form-grid" data-testid="manifest-fields">
      {fields.map((field) => {
        const label = pickText(field.label, language, packDefault);
        const error = fieldMessage(errors[`fields.${field.key}`]);
        const value = values?.[field.key] ?? "";
        return (
          <Field key={field.key} label={label} error={error} optional={!field.required && !label.includes(t("common.optional"))}>
            {(aria) => field.type === "select" ? (
              <select {...aria} value={value} required={field.required} onChange={(event) => onChange(field.key, event.target.value)}>
                <option value="">{t("common.choose")}</option>
                {field.options.map((option) => <option key={option.value} value={option.value}>{pickText(option.label, language, packDefault)}</option>)}
              </select>
            ) : field.type === "number" ? (
              <input {...aria} type="number" inputMode="numeric" value={value} required={field.required} onChange={(event) => onChange(field.key, event.target.value === "" ? "" : Number(event.target.value))} />
            ) : (
              <input {...aria} type="text" value={value} maxLength={field.max_length ?? 200} required={field.required} onChange={(event) => onChange(field.key, event.target.value)} />
            )}
          </Field>
        );
      })}
    </div>
  );
}
