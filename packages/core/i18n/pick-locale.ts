import { DEFAULT_LOCALE, type LocaleAdapter, type SupportedLocale } from "./types";

export function matchLocale(candidates: string[]): SupportedLocale {
  for (const candidate of candidates) {
    try {
      const { language } = new Intl.Locale(candidate.trim().replace(/_/g, "-"));
      if (language === "zh") return "zh-Hans";
      if (language === "en") return "en";
    } catch {
      // A stale cookie must not prevent matching the next browser preference.
    }
  }
  return DEFAULT_LOCALE;
}

export function pickLocale(adapter: LocaleAdapter): SupportedLocale {
  const choice = adapter.getUserChoice();
  if (choice) return matchLocale([choice]);
  return matchLocale(adapter.getSystemPreferences());
}
