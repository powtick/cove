import { existsSync, readFileSync } from "node:fs";

export interface ScenarioResult {
  readonly scenario: string;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface RecordManifest {
  readonly agent: string;
  readonly version: string;
  readonly platform: string;
  readonly date: string;
  readonly model: string;
  readonly scenarios: readonly ScenarioResult[];
  readonly skipped: Readonly<Record<string, string>>;
}

/** Check before running any scenarios. A single manifest describes one recording configuration. */
export function previousManifest(path: string, named: boolean, current: Pick<RecordManifest, "agent" | "version" | "platform" | "model">): RecordManifest | undefined {
  if (!named || !existsSync(path)) return undefined;
  const previous = JSON.parse(readFileSync(path, "utf8")) as RecordManifest;
  for (const key of ["agent", "version", "platform", "model"] as const) {
    if (previous[key] !== current[key]) throw new Error(`${path} has a different ${key}. Use a separate --out directory.`);
  }
  return previous;
}

export function formatManifest(run: RecordManifest, previous?: RecordManifest): string {
  // Updating a Map entry keeps the full run's order and drops any stale failure detail.
  const outcomes = new Map(previous?.scenarios.map((result) => [result.scenario, result]));
  for (const result of run.scenarios) outcomes.set(result.scenario, result);
  return `${JSON.stringify({ ...run, scenarios: [...outcomes.values()] }, null, 2)}\n`;
}
