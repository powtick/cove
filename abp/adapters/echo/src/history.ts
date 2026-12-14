import { baseName, type HistorySource, type NativeSessionInfo, underHome } from "@agent-bridge/adapter";
import { isJsonObject, parseJson, utf8Decode } from "@agent-bridge/protocol";

/** Where echo keeps its session record files: one `<native id>.jsonl` per session. */
export const sessionsDir = (home: string) => underHome(home, ".echo/sessions");

/**
 * Echo's history on this machine (`bridge.import@1`): the record files in
 * `$HOME/.echo/sessions/`. The first line of a file is the session header
 * `{"type":"session","id","cwd"?,"title"?,"created_at"?}` (echo writes it
 * when it creates the file); a file without one is not a session.
 */
export const history: HistorySource = {
  roots: ({ home }) => [sessionsDir(home)],
  classify: (path) => {
    const name = baseName(path);
    return name.endsWith(".jsonl") && !name.startsWith(".") ? "session" : "other";
  },
  summarize(head) {
    const text = utf8Decode(head);
    const end = text.indexOf("\n");
    if (end < 0) return undefined;
    const parsed = parseJson(text.slice(0, end));
    if (!parsed.ok || !isJsonObject(parsed.value)) return undefined;
    const line = parsed.value;
    if (line.type !== "session" || typeof line.id !== "string" || line.id === "") return undefined;
    const info: NativeSessionInfo = {
      native_id: line.id,
      ...(typeof line.cwd === "string" ? { cwd: line.cwd } : {}),
      ...(typeof line.title === "string" ? { title: line.title } : {}),
      ...(typeof line.created_at === "string" ? { created_at: line.created_at } : {}),
      // `echo-agent --session <id> --resume` continues it.
      resumable: true,
    };
    return info;
  },
};
