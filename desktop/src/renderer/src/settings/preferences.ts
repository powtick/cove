import type { Lang, Theme } from "../shared";

export type Appearance = "system" | Theme;
export type Language = "system" | Lang;

interface Preferences {
  readonly appearance: Appearance;
  readonly language: Language;
}

const STORE_KEY = "cove.desktop.appearance";
const DEFAULTS: Preferences = { appearance: "system", language: "system" };

export function readPreferences(storage: Pick<Storage, "getItem">): Preferences {
  try {
    const value: unknown = JSON.parse(storage.getItem(STORE_KEY) ?? "null");
    if (!value || typeof value !== "object") return DEFAULTS;
    const appearance = Reflect.get(value, "appearance");
    const language = Reflect.get(value, "language");
    return { appearance: appearance === "light" || appearance === "dark" ? appearance : "system", language: language === "en" || language === "zh" ? language : "system" };
  } catch {
    return DEFAULTS;
  }
}

export function savePreferences(storage: Pick<Storage, "setItem">, value: Preferences): void {
  try {
    storage.setItem(STORE_KEY, JSON.stringify({ appearance: value.appearance, language: value.language }));
  } catch {
    // The preference still applies to this window if storage is unavailable.
  }
}

export function resolveTheme(appearance: Appearance, dark: boolean): Theme {
  return appearance === "system" ? (dark ? "dark" : "light") : appearance;
}

export function resolveLanguage(language: Language, system: string): Lang {
  return language === "system" ? (/^zh(?:-|$)/i.test(system) ? "zh" : "en") : language;
}

export const SYSTEM_DARK = "(prefers-color-scheme: dark)";

const DOMAIN_KEY = "cove.desktop.domain";

/** Only the hub id is a preference. Session and draft data stay with their domain. */
export function readDomain(storage: Pick<Storage, "getItem">) {
  try {
    return storage.getItem(DOMAIN_KEY);
  } catch {
    return null;
  }
}

const TOPIC_KEY = "cove.desktop.topic";

/** The topic last on the topics page: the App opens on it. */
export function readTopic(storage: Pick<Storage, "getItem">): string | null {
  try {
    return storage.getItem(TOPIC_KEY);
  } catch {
    return null;
  }
}

export function saveTopic(storage: Pick<Storage, "setItem">, topic: string): void {
  try {
    storage.setItem(TOPIC_KEY, topic);
  } catch {
    // The page still works in this window.
  }
}

export const SCOPE_KEY = "cove.desktop.domain-filter";

/** The domain filter's choice on this computer; null shows every domain. */
export function readScope(storage: Pick<Storage, "getItem">): string | null {
  try {
    return storage.getItem(SCOPE_KEY);
  } catch {
    return null;
  }
}

export function saveScope(storage: Pick<Storage, "setItem" | "removeItem">, scope: string | null): void {
  try {
    if (scope) storage.setItem(SCOPE_KEY, scope);
    else storage.removeItem(SCOPE_KEY);
  } catch {
    // The filter still works in this window.
  }
}

export function saveDomain(storage: Pick<Storage, "setItem" | "removeItem">, domain: string | null) {
  try {
    if (domain) storage.setItem(DOMAIN_KEY, domain);
    else storage.removeItem(DOMAIN_KEY);
  } catch {
    // Switching still works in this window.
  }
}
