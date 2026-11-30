// Localisation for the coach app (spec E10, contract §3 "i18n"). All learner-facing text comes
// from translation files. Adding a language = adding a JSON file + review, no code change.
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./locales/en.json";
import hi from "./locales/hi.json";
import { SUPPORTED_LOCALES } from "../shared/validation.js";

export const resources = { en: { translation: en }, hi: { translation: hi } };

if (!i18n.isInitialized) {
  i18n.use(initReactI18next).init({
    resources,
    lng: "en",
    fallbackLng: "en",
    supportedLngs: SUPPORTED_LOCALES.map((locale) => locale.code),
    interpolation: { escapeValue: false }, // React escapes; provider text is never injected as HTML
    returnNull: false,
  });
}

let chosenLocale = null;
/** The learner picked a language on screen (before it is saved): it must win over pack defaults that load later. */
export function chooseLocale(code) {
  chosenLocale = code;
  applyLocale(code);
}
export function chosenLocaleThisSession() { return chosenLocale; }
export function forgetChosenLocale() { chosenLocale = null; }

export function applyLocale(code) {
  const supported = SUPPORTED_LOCALES.find((locale) => locale.code === code) ?? SUPPORTED_LOCALES[0];
  if (i18n.language !== supported.code) i18n.changeLanguage(supported.code);
  if (typeof document !== "undefined") {
    document.documentElement.lang = supported.code;
    document.documentElement.dir = supported.dir; // RTL-ready
  }
}

/** Pick a pack translation object ({en, hi}) using the same fallback order. */
export function pickText(value, language, packDefault = "en") {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value[language] ?? value[packDefault] ?? value.en ?? Object.values(value)[0] ?? "";
}

export default i18n;
