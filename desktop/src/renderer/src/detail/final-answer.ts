import type { Block } from "../conversation";

/** What counts of a turn's segments (`TurnSegments.tsx`). */
interface Segment {
  readonly kind: string;
  readonly block?: Block;
  readonly notice?: true | undefined;
}

/**
 * The segment a finished turn's final answer starts with: the first of the last replies and plans that follow each
 * other. Notices and empty replies between them don't part them; -1 when the turn ends in an error or says nothing.
 */
export function answerStart(segments: readonly Segment[]): number {
  const part = (seg: Segment | undefined) => {
    if (seg?.kind !== "reply" || !seg.block) return "other";
    if ("error" in seg.block) return "error";
    return seg.notice || ("md" in seg.block && seg.block.md === "") ? "quiet" : "answer";
  };
  let at = segments.findLastIndex((seg) => ["answer", "error"].includes(part(seg)));
  if (part(segments[at]) !== "answer") return -1;
  let start = at;
  for (; ["answer", "quiet"].includes(part(segments[at])); at--) if (part(segments[at]) === "answer") start = at;
  return start;
}
