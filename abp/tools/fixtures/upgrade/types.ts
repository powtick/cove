// The machine-readable result of `bun run upgrade-check`: what the script
// could decide, what it could not, and where to look.

/** Where a difference shows. */
export interface Evidence {
  readonly side: "baseline" | "recorded";
  /** The file inside the scenario (or version) directory. */
  readonly file: string;
  readonly line?: number;
  /** The screen snapshot's name. */
  readonly snapshot?: string;
  /** A short excerpt or the value compared. */
  readonly detail?: string;
}

/** One difference for the agent to judge. */
export interface Difference {
  readonly scenario: string;
  readonly check: string;
  readonly summary: string;
  readonly evidence: Evidence;
}

/** One check the script ran. */
export interface UpgradeCheck {
  readonly name: string;
  readonly status: "pass" | "fail" | "unavailable";
  readonly detail: string;
}

/** The whole result. */
export interface UpgradeReport {
  readonly agent: string;
  readonly baseline_version: string;
  readonly baseline_dir: string;
  readonly recorded_version: string;
  readonly recorded_dir: string;
  readonly platform?: string;
  readonly recorded_at?: string;
  readonly model?: string;
  readonly verdict: "clean" | "needs_review" | "blocked";
  readonly blocked: readonly { readonly check: string; readonly detail: string }[];
  readonly checks: readonly UpgradeCheck[];
  readonly differences: readonly Difference[];
  readonly notes: readonly string[];
  readonly counts: {
    readonly baseline_scenarios: number;
    readonly recorded_scenarios: number;
    readonly compared: number;
    readonly differences: number;
  };
  readonly next: readonly string[];
}
