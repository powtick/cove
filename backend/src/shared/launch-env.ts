/** Apply the agent profile's exact names and trailing-star prefixes to an inherited environment. */
export function scrubEnv(env: Readonly<Record<string, string>>, patterns: readonly string[] = [], platform?: NodeJS.Platform): Record<string, string> {
  const fold = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  const folded = patterns.map(fold);
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => {
      const name = fold(key);
      return !folded.some((pattern) => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern));
    }),
  );
}
