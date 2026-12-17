// Both the hook entry point and the host adapter recognize the address hc gives its children.
export const TERMINAL_ID_ENV = "HC_TERMINAL_ID";
export function herdrCoreTerminal(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== "win32") return env[TERMINAL_ID_ENV] || undefined;
  const wanted = TERMINAL_ID_ENV.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted) return value || undefined;
  }
  return undefined;
}
