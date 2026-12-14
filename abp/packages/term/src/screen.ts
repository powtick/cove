/**
 * Screen snapshot format.
 *
 * A snapshot is the visible text grid at one moment, as JSON:
 *
 * ```json
 * {"cols": 80, "rows": 2, "lines": ["$ ls", ""], "cursor": {"row": 1, "col": 0}}
 * ```
 *
 * `lines` has exactly `rows` entries with trailing spaces trimmed; wide
 * characters occupy one entry in the string. Colors are not part of the
 * format; `styles` optionally marks dim, inverse and bold runs, which screen
 * parsers use to tell placeholder text from real input and to find the
 * highlighted option.
 */

import * as z from "zod";

import { trimEnd } from "./whitespace.js";

const cells = z.int().min(0).max(0xffff);

export const CursorSchema = z
  .object({
    row: cells.describe("Row from the top, zero-based."),
    col: cells.describe("Column from the left, zero-based."),
    visible: z.boolean().optional().describe("Whether the cursor is shown. Absent means shown."),
  })
  .describe("Cursor position, zero-based.");
export type Cursor = z.infer<typeof CursorSchema>;

export const StyleRunSchema = z
  .object({
    start: cells.describe("Start in `lines[row]`, in code points (a wide character is one code point but two columns)."),
    length: cells.describe("Length in code points."),
    dim: z.boolean().optional(),
    inverse: z.boolean().optional(),
    bold: z.boolean().optional(),
  })
  .describe("A run of styled text in one row.");
export type StyleRun = z.infer<typeof StyleRunSchema>;

export const ScreenSnapshotSchema = z
  .object({
    cols: cells.describe("Width in cells."),
    rows: cells.describe("Height in cells."),
    lines: z.array(z.string()).describe("One string per row, trailing spaces trimmed."),
    cursor: CursorSchema.default(() => ({ row: 0, col: 0 })),
    alt_screen: z.boolean().optional().describe("Whether the alternate screen is active. Absent means not active."),
    title: z.string().optional().describe("Window title set by the program."),
    styles: z.array(z.array(StyleRunSchema)).optional().describe("Styled runs per row (same length as `lines` when present). Absent: no style information."),
  })
  .describe("The visible screen at one moment.");
export type ScreenSnapshot = z.infer<typeof ScreenSnapshotSchema>;

/** Whether the cursor is shown (an absent `visible` means shown). */
export function cursorVisible(cursor: Cursor): boolean {
  return cursor.visible ?? true;
}

/** A blank screen. */
export function blankScreen(cols: number, rows: number): ScreenSnapshot {
  return { cols, rows, lines: Array.from({ length: rows }, () => ""), cursor: { row: 0, col: 0 } };
}

/** A screen holding `text` (split on `\n`), padded or cut to `rows`. */
export function screenFromText(cols: number, rows: number, text: string): ScreenSnapshot {
  const screen = blankScreen(cols, rows);
  const lines = text.split("\n");
  for (let i = 0; i < rows && i < lines.length; i++) screen.lines[i] = trimEnd(lines[i]!);
  return screen;
}

/** One row, if it exists. */
export function screenLine(screen: ScreenSnapshot, row: number): string | undefined {
  return Number.isInteger(row) && row >= 0 ? screen.lines[row] : undefined;
}

/** All rows joined with `\n`, without trailing blank rows. */
export function screenText(screen: ScreenSnapshot): string {
  let end = screen.lines.length;
  while (end > 0 && screen.lines[end - 1] === "") end--;
  return screen.lines.slice(0, end).join("\n");
}

/** Whether any row contains `needle`. */
export function screenContains(screen: ScreenSnapshot, needle: string): boolean {
  return screen.lines.some((line) => line.includes(needle));
}

/** Index of the first row containing `needle`. */
export function screenFindRow(screen: ScreenSnapshot, needle: string): number | undefined {
  const i = screen.lines.findIndex((line) => line.includes(needle));
  return i < 0 || i > 0xffff ? undefined : i;
}

/** The style runs of a row that cover code point `index`. */
export function styleAt(screen: ScreenSnapshot, row: number, index: number): StyleRun | undefined {
  return screen.styles?.[row]?.find((r) => index >= r.start && index < r.start + r.length);
}

/** The row's text without its dim runs (placeholder text), trailing spaces trimmed. */
export function lineWithoutDim(screen: ScreenSnapshot, row: number): string {
  const line = screen.lines[row] ?? "";
  const runs = screen.styles?.[row]?.filter((r) => r.dim) ?? [];
  if (runs.length === 0) return line;
  const chars = Array.from(line);
  for (const r of runs) for (let i = r.start; i < r.start + r.length && i < chars.length; i++) chars[i] = " ";
  return trimEnd(chars.join(""));
}
