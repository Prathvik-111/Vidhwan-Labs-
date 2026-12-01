const LOCALE_TAGS = {
  en: "en-IN",
  hi: "hi-IN",
  kn: "kn-IN",
  te: "te-IN",
  ta: "ta-IN",
};

function dateValue(value) {
  if (value instanceof Date) return value;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T12:00:00`);
  return new Date(value);
}

function localeTag(locale) {
  const language = String(locale || "en").toLowerCase().split("-")[0];
  return LOCALE_TAGS[language] ?? locale ?? "en-IN";
}

export function formatDate(value, locale, options) {
  return new Intl.DateTimeFormat(localeTag(locale), options ?? { day: "2-digit", month: "short", year: "numeric" }).format(dateValue(value));
}

export function formatDateTime(value, locale) {
  return new Intl.DateTimeFormat(localeTag(locale), { dateStyle: "medium", timeStyle: "short" }).format(dateValue(value));
}
