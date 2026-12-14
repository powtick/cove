/** Local Markdown destinations are absolute paths on the agent's host. Leave code and other schemes alone. */
export function localLinks(text: string): string {
  if (!text.includes("sandbox:/")) return text;
  let fence: string | undefined;
  return text
    .split("\n")
    .map((line) => {
      if (fence) {
        const end = /^ {0,3}(`+|~+)\s*$/.exec(line)?.[1];
        if (end?.startsWith(fence)) fence = undefined;
        return line;
      }
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence || /^(?: {4}|\t)/.test(line)) return line;
      return line.replace(/(`+).*?\1(?!`)|(?:\]\(\s*<?|^ {0,3}\[[^\]]+\]:\s*<?|<)sandbox:\/(?!\/)/g, (match, code) => (code ? match : match.replace("sandbox:/", "file:///")));
    })
    .join("\n");
}
