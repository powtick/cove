import type { ScreenSnapshot } from "@agent-bridge/term";

// 2.1.357, coord-zh at 40.71, 41.05 and 41.36 seconds. Each Ctrl+U removes one screen row.
export const wrappedChinese = [
  "先别急着合并，把刚才说的三处都改完以后再跑一遍完整的检查，然后把结果写进报告里，最后告诉我有没有",
  "失败的项目，如果有就把日志的最后几行贴出来，不用解释原因，也不用再做别的事情，只要回复收到两个字",
  "就可以了。",
];

export function composer(rows: string[]): ScreenSnapshot {
  const rule = "─".repeat(100);
  const lines = [rule, `❯ ${rows[0] ?? ""}`, ...rows.slice(1).map((line) => `  ${line}`), rule, "  ⏸ manual mode on"];
  return { lines, cols: 100, rows: lines.length, cursor: { row: lines.length - 3, col: 2 } };
}
