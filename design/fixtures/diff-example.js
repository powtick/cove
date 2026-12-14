import { editsOf } from "./diffs.js";

// ?diff=<session>: one edit with two long files and a deletion. The second page starts
// after a multibyte line and includes the end of a hunk that isn't in the bounded preview.
const path = "packages/workspace/src/features/notifications/preferences/panels/delivery/channels/email/templates/digest/renderDigest.ts";
const first = [
  "--- a/renderDigest.ts",
  "+++ b/renderDigest.ts",
  "@@ -41,3 +41,23 @@",
  " export function renderDigest() {",
  '-  return "Daily digest";',
  '+  const title = "Daily digest · 08 UTC";',
  '+  const groups = ["inbox", "mentions", "replies", "reviews", "milestones", "pull requests", "discussions", "releases"];',
  "+  return [",
].join("\n");
const second = [...Array.from({ length: 17 }, (_, n) => `+    section(title, groups, ${n + 1}),`), '+  ].join("\\n");', " }"].join("\n");
const encoder = new TextEncoder();
const head = `${first}\n`;
const bytes = encoder.encode(head + second).length;

/** @param {{session: string, machine:string}} target
 * @param {(entry:{action:"item/content",session:string,machine:string,item:string,field:string,offset:number})=>void} record
 * @param {boolean} [failSecondPage]
 * @returns {import("./item-content.js").ReadPage}
 */
export function exampleReader(target, record, failSecondPage = false) {
  return async (field, offset) => {
    record({ action: "item/content", ...target, item: "digest", field, offset });
    if (field !== "content.1" || (offset !== 0 && offset !== encoder.encode(head).length)) throw new Error("Unexpected item/content request");
    if (failSecondPage && offset !== 0) return { text: "", offset, total_bytes: bytes, eof: false };
    return { text: offset === 0 ? head : second, offset, total_bytes: bytes, eof: offset !== 0 };
  };
}

/** @param {{title: string, since: string}} session */
export function diffExample(session) {
  const newFile = Array.from({ length: 24 }, (_, n) => `export const hour${n} = "${String(n).padStart(2, "0")}:00";`).join("\n");
  const edits = editsOf(
    [
      { field: "content.1", path: { path }, change: "modify", patch: { text: `${first}\n…\n }`, bytes, truncated: "bridge" } },
      { field: "content.2", path: { path: "src/hours.ts" }, change: "add", new_text: { text: newFile, bytes: newFile.length } },
      { field: "content.3", path: { path: "src/legacy.ts" }, change: "delete", old_text: { text: "export {};\n", bytes: 11 } },
    ],
    true,
  );
  /** @type {import("./tools.js").Step} */
  const step = { tool: "edit", label: "renderDigest.ts, hours.ts, legacy.ts", edits };
  return { turns: [{ from: { kind: /** @type {const} */ ("you"), device: "Mac", at: session.since }, text: session.title, steps: [step] }] };
}
