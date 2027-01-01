// An example that needs no service: it ticks once a minute and keeps a few notes.
// It uses every part of a plugin once; delete what yours does not need.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Context, type CoveEvent, emit, loginExpired, run } from "./cove.ts";

const MINUTE = 60_000;
let context: Context;
let notes: { book?: string; id: string; text: string; at: string }[] = [];

/** The event of one minute. Its number is its id and its cursor, so nothing is missing or double after a restart. */
export function tick(minute: number): CoveEvent {
  const at = new Date(minute * MINUTE).toISOString();
  return { id: `tick-${minute}`, cursor: String(minute), at, type: "tick", source: { id: "clock", name: "Clock" }, title: `It is ${at.slice(11, 16)} UTC` };
}

/** The minutes after `cursor` up to now; none the first time. */
export function due(cursor: string | null, now: number): number[] {
  const current = Math.floor(now / MINUTE);
  const last = cursor === null ? current : Number(cursor);
  return Array.from({ length: Math.max(0, current - last) }, (_, i) => last + i + 1);
}

/** A key that starts with `demo-short` stops working after five minutes, to try signing in again. */
function expireLater(): void {
  if (context.secrets.key?.startsWith("demo-short")) setTimeout(loginExpired, 5 * MINUTE);
}

const file = () => context.data_dir && join(context.data_dir, "notes.json");

async function readNotes(): Promise<void> {
  const path = file();
  if (path) notes = JSON.parse(await readFile(path, "utf8").catch(() => "[]"));
}

if (import.meta.main) {
  let form: Record<string, string> = {};
  await run({
    start: async (given) => {
      context = given;
      await readNotes();
      if (given.account) expireLater();
    },
    listen: (cursor) => {
      let last = cursor ?? String(Math.floor(Date.now() / MINUTE));
      let busy = false;
      const catchUp = async () => {
        if (busy || context.settings.ticks === false) return;
        busy = true;
        try {
          for (const minute of due(last, Date.now())) {
            await emit(tick(minute));
            last = String(minute);
          }
        } catch (error) {
          console.error(error);
        } finally {
          busy = false;
        }
      };
      setInterval(catchUp, 1000);
    },
    recent: () => [tick(Math.floor(Date.now() / MINUTE))],
    login: {
      start: () => ({
        kind: "form",
        fields: [
          { key: "name", label: "Name", required: true },
          { key: "key", label: "Key (starts with demo-)", type: "password", required: true },
        ],
      }),
      next: (values) => {
        if (values.code !== undefined) {
          if (values.code !== "1234") throw new Error("That is not the code. It is 1234.");
          return { kind: "done", account: { id: form.name ?? "", name: form.name ?? "" }, secrets: { key: form.key ?? "" } };
        }
        if (!values.key?.startsWith("demo-")) throw new Error("The key starts with demo-.");
        form = values;
        return { kind: "page", url: "https://example.com/", paste: "Code (type 1234)" };
      },
    },
    options: () => [
      { value: "work", label: "Work" },
      { value: "home", label: "Home" },
    ],
    preview(name, { text }) {
      if (name !== "add") throw new Error("Unknown action");
      return {
        title: "Add a note",
        verb: "Add",
        blocks: [
          { kind: "fields", items: [{ label: "Account", value: context.account?.name ?? "Local" }] },
          { kind: "text", text: String(text) },
          {
            kind: "choice",
            id: "book",
            label: "Notebook",
            options: [
              { id: "personal", label: "Personal", recommended: true },
              { id: "work", label: "Work" },
            ],
          },
        ],
      };
    },
    tools: {
      list: () => (notes.length === 0 ? "There are no notes yet." : notes.map((note) => `- [${note.book ?? "personal"}] ${note.text}`).join("\n")),
      add: async ({ text, book = "personal" }, caller) => {
        if (!caller.approved) throw new Error("Approve the note in Cove first.");
        const note = { book: String(book), id: `note-${crypto.randomUUID()}`, text: String(text), at: new Date().toISOString() };
        notes.push(note);
        const path = file();
        if (path) await writeFile(path, JSON.stringify(notes));
        console.error(`A note from ${caller.session ?? caller.device ?? "somewhere"}`);
        await emit({ id: note.id, at: note.at, type: "note_added", source: { id: note.book, name: note.book }, title: note.text });
        return "Added.";
      },
    },
  });
}
