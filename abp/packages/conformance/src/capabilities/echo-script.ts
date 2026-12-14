import echo from "@agent-bridge/adapter-echo";
import { utf8Encode } from "@agent-bridge/protocol";
import { screenFromText } from "@agent-bridge/term";

import type { World } from "../world.js";
import type { AgentScript } from "./script.js";

/** Native ids of sessions the user started outside the bridge (their hooks carry no `X-ABP-Session`), by the world's machine. */
const externals = new WeakMap<object, Map<string, string>>();

const native = (world: World, session: string) => externals.get(world.machine)?.get(session) ?? `n-${session}`;
const file = (world: World, session: string) => `${world.home}/.echo/sessions/${native(world, session)}.jsonl`;

/** A hook of the session's echo process: with its ABP session header, unless the user started it outside the bridge. */
const hook = (world: World, session: string, payload: { event: string } & Record<string, unknown>) => {
  const { event, ...rest } = payload;
  return world.hook("echo", { event, session_id: native(world, session), ...rest }, externals.get(world.machine)?.has(session) ? undefined : session);
};

let replies = 0;

/** Each session's prompts and replies so far, for a fork's copy, by the world's machine. */
const conversations = new WeakMap<object, Map<string, { prompt: string; reply: string }[]>>();
const conversation = (world: World, session: string) => {
  let map = conversations.get(world.machine);
  if (!map) {
    map = new Map();
    conversations.set(world.machine, map);
  }
  let turns = map.get(session);
  if (!turns) {
    turns = [];
    map.set(session, turns);
  }
  return turns;
};

/** Echo, scripted: hooks and record lines in echo's own format. */
export const echoScript: AgentScript = {
  agent: echo,
  async start(world, options = {}) {
    const id = `00000000-0000-7000-8000-${String(world.clients.size + world.store.sessions().length + 1).padStart(12, "0")}`;
    const size = options.size ?? world.size ?? { cols: 80, rows: 24 };
    await world.open({ id, agent: "echo", agent_version: "1.0.0", native_id: native(world, id), terminal: { writable: true, cols: size.cols, rows: size.rows } });
    await hook(world, id, { event: "SessionStart", transcript_path: file(world, id) });
    return id;
  },
  async ready(world, session) {
    await hook(world, session, { event: "SessionStart", transcript_path: file(world, session) });
  },
  async deliver(world, session, text) {
    const typed = text ?? lastPrompt(world, session);
    conversation(world, session).push({ prompt: typed, reply: "" });
    await hook(world, session, { event: "UserPromptSubmit", prompt: typed });
  },
  async reply(world, session, text, options = {}) {
    replies++;
    const last = conversation(world, session).at(-1);
    if (last) last.reply = text;
    await world.append(file(world, session), { type: "agent", id: options.id ?? `a${replies}`, text, ...(options.final === false ? { final: false } : {}) });
  },
  async stream(world, session, id, append) {
    await world.append(file(world, session), { type: "agent_delta", id, append });
  },
  async toolCall(world, session, id, name, kind = "execute") {
    await world.append(file(world, session), { type: "tool_call", id, name, kind, input: { command: name } });
  },
  async toolResult(world, session, id, output) {
    await world.append(file(world, session), { type: "tool_result", id, status: "completed", output });
  },
  async endTurn(world, session, options = {}) {
    await hook(world, session, { event: "Stop", ...(options.interrupted ? { interrupted: true } : {}) });
  },
  async permission(world, session, tool) {
    const before = new Set(world.notices.flatMap((n) => (n.kind === "event" && n.event.type === "interaction_opened" ? [(n.event as { interaction: { id: string } }).interaction.id] : [])));
    const held = world.hookLater(
      "echo",
      { event: "PermissionRequest", session_id: native(world, session), tool, input: { command: tool } },
      externals.get(world.machine)?.has(session) ? undefined : session,
    );
    await world.settle();
    const opened = world.notices
      .flatMap((n) => (n.kind === "event" && n.event.type === "interaction_opened" ? [(n.event as { interaction: { id: string } }).interaction.id] : []))
      .filter((id) => !before.has(id));
    return { interaction: opened.at(-1)!, held };
  },
  async answerAtTerminal(world, session, interaction, option) {
    await world.append(file(world, session), { type: "answer", interaction, option });
  },
  async question(world, session, id, shape = {}) {
    const mode = shape.mode ?? "single";
    const questions = Array.from({ length: shape.count ?? 1 }, (_, i) => ({
      id: `q${i + 1}`,
      text: `Which one (${i + 1})?`,
      mode,
      ...(mode === "text"
        ? {}
        : {
            options: [
              { id: "a", label: "A" },
              { id: "b", label: "B" },
            ],
          }),
    }));
    await world.append(file(world, session), { type: "question", id, questions });
    return id;
  },
  async form(world, session, id) {
    await world.append(file(world, session), {
      type: "form",
      id,
      title: "Details",
      fields: [
        { id: "name", label: "Name", type: "string", required: true },
        { id: "count", label: "Count", type: "integer" },
      ],
    });
    return id;
  },
  async forkStarted(world, from, session) {
    // Echo copies the conversation into the fork's file: the parent's prompts and replies.
    await world.append(file(world, session), { type: "history", turns: conversation(world, from) });
    await hook(world, session, { event: "SessionStart", transcript_path: file(world, session) });
  },
  async rewind(world, session, turn) {
    await world.append(file(world, session), { type: "rewind", to: turn });
  },
  async configChanged(world, session, id, value) {
    await world.append(file(world, session), { type: "config", id, value });
  },
  async title(world, session, title) {
    await world.append(file(world, session), { type: "title", text: title });
  },
  async todos(world, session, id, entries) {
    await world.append(file(world, session), { type: "todo", id, entries });
  },
  async activity(world, session, text) {
    await world.append(file(world, session), { type: "status", ...(text === undefined ? {} : { text }) });
  },
  async inputBox(world, session, text) {
    await world.screen(session, screenFromText(80, 24, `echo 1.0.0\n> ${text}`));
  },
  async external(world) {
    // Global hooks report a session the product did not start (no X-ABP-Session header); its version is not known.
    const id = `x-${world.notices.length}`;
    const before = new Set(opened(world));
    await world.hook("echo", { event: "SessionStart", session_id: id, transcript_path: `${world.home}/.echo/sessions/${id}.jsonl` });
    const session = opened(world).find((s) => !before.has(s))!;
    if (!externals.has(world.machine)) externals.set(world.machine, new Map());
    externals.get(world.machine)!.set(session, id);
    return session;
  },
  async history(world, native, text) {
    const path = `${world.home}/.echo/sessions/${native}.jsonl`;
    world.files.set(path, utf8Encode(lines({ type: "session", id: native, cwd: "/path/to/repo", created_at: "2025-12-31T09:00:00.000Z" }, { type: "agent", id: `${native}-m1`, text })));
    return path;
  },
  async deliverAttachment(world, session, part) {
    // Echo records the prompt as typed (the staged path written `@path`) and lists what it attached.
    await hook(world, session, {
      event: "UserPromptSubmit",
      prompt: lastPrompt(world, session),
      attachments: [{ kind: part.type === "image" ? "image" : "file", ...(part.name === undefined ? {} : { name: part.name }), ...(part.mime === undefined ? {} : { mime: part.mime }) }],
    });
  },
  async take(world, session, text) {
    await world.append(file(world, session), { type: "queued", text: text ?? lastPrompt(world, session) });
  },
  async commandFile(world, name, description) {
    world.files.set(`${world.home}/.echo/commands/${name}.md`, utf8Encode(`${description}\n\nThe command's prompt.\n`));
  },
  async skill(world, session, name) {
    await world.append(file(world, session), { type: "skill", name, description: `The ${name} skill` });
  },
};

const lines = (...values: object[]) => values.map((v) => `${JSON.stringify(v)}\n`).join("");

/** Sessions the bridge announced so far. */
const opened = (world: World) => world.notices.flatMap((n) => (n.kind === "session_opened" ? [n.session.id] : []));

/** Keep write boundaries to distinguish pasted newlines from Enter. */
export function lastPrompt(world: World, session: string): string {
  return lastTyped(world.writes.get(session) ?? []);
}

/** A CR inside a paste is a newline. A CR at the end of a write can also submit a menu selection. */
export function lastTyped(writes: readonly string[]): string {
  const lines = writes
    .map((write) => write.replace(/\r(?!$)/g, "\n"))
    .join("")
    .replace(/\x1b\[20[01]~/g, "")
    .split("\r")
    .filter((l) => l !== "");
  return lines.at(-1) ?? "";
}
