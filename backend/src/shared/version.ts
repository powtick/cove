// Comparing release versions of `cove` and the apps (`1.4.2`, `1.5.0-beta.1`): numeric parts in order, then a
// pre-release sorts before its release and among others as semver says. Build metadata (`+…`) is ignored.

/** Negative when `a` is older than `b`, zero when equal, positive when newer. Malformed parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const [partsA, preA] = parse(a);
  const [partsB, preB] = parse(b);
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (preA === preB) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  return comparePrereleases(preA.split("."), preB.split("."));
}

/** Identifier by identifier, as semver orders them: numbers by value and before words, and a list before a longer one it starts. */
function comparePrereleases(a: readonly string[], b: readonly string[]): number {
  for (const [i, x] of a.entries()) {
    const y = b[i];
    if (y === undefined) return 1;
    if (x === y) continue;
    const [numberX, numberY] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (numberX !== numberY) return numberX ? -1 : 1;
    const diff = numberX ? Number(x) - Number(y) : x < y ? -1 : 1;
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function parse(version: string): [number[], string | undefined] {
  const plus = version.indexOf("+");
  const bare = plus === -1 ? version : version.slice(0, plus);
  const dash = bare.indexOf("-");
  const core = dash === -1 ? bare : bare.slice(0, dash);
  return [core.split(".").map((n) => Number.parseInt(n, 10) || 0), dash === -1 ? undefined : bare.slice(dash + 1)];
}

/** Whether `version` is older than `min`. */
export function olderThan(version: string, min: string): boolean {
  return compareVersions(version, min) < 0;
}
