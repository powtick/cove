// The human-readable summary of an upgrade check.
import type { Difference, UpgradeReport } from "./types.js";

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** The report as Markdown. */
export function markdown(report: UpgradeReport): string {
  const lines: string[] = [
    `# Upgrade check: ${report.agent} ${report.baseline_version} → ${report.recorded_version}`,
    "",
    `**Verdict: ${report.verdict}**`,
    "",
    `- compared ${report.counts.compared} scenario(s): ${report.counts.recorded_scenarios} recorded against ${report.counts.baseline_scenarios} in the baseline`,
    `- ${report.counts.differences} difference(s)`,
    ...(report.platform === undefined ? [] : [`- recorded on ${report.platform}${report.recorded_at === undefined ? "" : `, ${report.recorded_at}`}`]),
    ...(report.model === undefined ? [] : [`- model ${report.model}`]),
    "",
  ];
  if (report.blocked.length > 0) {
    lines.push("## Blocked", "");
    for (const blocked of report.blocked) lines.push(`- **${blocked.check}**: ${blocked.detail}`);
    lines.push("");
  }
  lines.push("## Checks", "", "| check | status | detail |", "| --- | --- | --- |");
  for (const check of report.checks) lines.push(`| ${cell(check.name)} | ${check.status} | ${cell(check.detail)} |`);
  lines.push("");
  if (report.differences.length > 0) {
    const byScenario = new Map<string, Difference[]>();
    for (const difference of report.differences) {
      const list = byScenario.get(difference.scenario) ?? [];
      list.push(difference);
      byScenario.set(difference.scenario, list);
    }
    lines.push("## Differences", "");
    for (const [scenario, list] of byScenario) {
      lines.push(`### ${scenario}`, "");
      for (const d of list) {
        const evidence = [
          `${d.evidence.side}/${d.evidence.file}${d.evidence.line === undefined ? "" : `:${d.evidence.line}`}`,
          ...(d.evidence.snapshot === undefined ? [] : [d.evidence.snapshot]),
        ].join(" ");
        lines.push(`- **${d.check}**: ${d.summary} — evidence: \`${evidence}\``);
      }
      lines.push("");
    }
  }
  if (report.notes.length > 0) {
    lines.push("## Notes", "");
    for (const note of report.notes) lines.push(`- ${note}`);
    lines.push("");
  }
  lines.push("## Next", "");
  for (const step of report.next) lines.push(`1. ${step}`);
  lines.push("");
  return lines.join("\n");
}
