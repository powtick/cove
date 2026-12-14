/** Apply the agent profile's exact names and trailing-star prefixes to an inherited environment. */
export function scrubEnv(env: Readonly<Record<string, string>>, patterns: readonly string[] = []): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !patterns.some((pattern) => (pattern.endsWith("*") ? key.startsWith(pattern.slice(0, -1)) : key === pattern))));
}
