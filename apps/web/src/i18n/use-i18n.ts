import { createContext, useContext } from "react";
import type { Locale, Translations } from "./types";
import { en } from "./en";

interface I18nContextValue {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: Translations;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "en",
  setLocale: () => {},
  t: en,
});

export function useI18n() {
  return useContext(I18nContext);
}

export { I18nContext };
export type { I18nContextValue };
