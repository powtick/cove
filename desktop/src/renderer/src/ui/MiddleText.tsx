/**
 * Truncates in the middle so the distinguishing end of a repo, branch or machine name stays visible
 * (design/foundations.md §Truncation): the head shrinks with an ellipsis, the last few characters never do.
 */
export function MiddleText({ text, keep = 10, className = "", tooltip = true }: { text: string; keep?: number; className?: string; tooltip?: boolean }) {
  const cut = text.length > keep + 4 ? text.length - keep : text.length;
  return (
    <span className={`flex min-w-0 overflow-hidden ${className}`} title={tooltip ? text : undefined}>
      {/* whitespace-pre: a space where the text is cut is kept, not collapsed ("fieldnotes · New Worktree"). */}
      <span className="overflow-hidden text-ellipsis whitespace-pre">{text.slice(0, cut)}</span>
      {cut < text.length && <span className="shrink-0 whitespace-pre">{text.slice(cut)}</span>}
    </span>
  );
}
