// Both the hook entry point and the host adapter recognize the address hc gives its children.
export const TERMINAL_ID_ENV = "HC_TERMINAL_ID";
export function herdrCoreTerminal(env: Readonly<Record<string, string | undefined>>): string | undefined {
  return env[TERMINAL_ID_ENV] || undefined;
}
