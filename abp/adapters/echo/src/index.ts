/**
 * Echo: a fake agent for tests and the dev tool, built only on the adapter
 * contract. It shows that one `defineAgent` call is enough to bridge an
 * agent end to end, and it exercises everything that does not depend on a
 * real agent: hooks (one held for remote answers), session record files,
 * OSC 7501, a screen parser, streamed text, tool calls and their results,
 * permissions, questions and forms, steering, the queue, interrupts,
 * rewinds, settings, commands (built in, from command files, found in its
 * records) and actions, file references and attachments, its history for
 * importing, and long output.
 *
 * Test-only. Never published, never registered in a product.
 */

import {
  answerDialogByOption,
  answerViaHook,
  baseName,
  type CommandSource,
  defineAgent,
  type HookDecision,
  type InputStrategy,
  interruptSafely,
  pasteAndSubmit,
  recalledDraft,
  refuse,
  sequence,
  underHome,
} from "@agent-bridge/adapter";
import { ok, utf8Decode } from "@agent-bridge/protocol";

import { ECHO_COMMANDS, echoDecoder } from "./decoder.js";
import { history, sessionsDir } from "./history.js";
import { hooks } from "./hooks.js";

export { DECODER_VERSION, ECHO_ACTIONS, ECHO_COMMANDS, ECHO_CONFIG, echoDecoder } from "./decoder.js";
export { history } from "./history.js";
export { HOLD_BUDGET_MS, hooks, REQUIRED_HOOKS } from "./hooks.js";

const DIALOG = /^\[(\w+)\] Allow (.+)\? \[(.+)\]$/;

/** Pastes text and submits it, then finishes. */
const typeLine = (text: string): InputStrategy => pasteAndSubmit(text, { refuseDraft: false });

/** Where echo keeps custom slash commands: one `<name>.md` per command, its first line the description. */
const commandsDir = (home: string) => underHome(home, ".echo/commands");

/**
 * Echo's slash commands (`session.commands@1`): the built-in table, the
 * command files in `$HOME/.echo/commands/` and in the project's
 * `<cwd>/.echo/commands/`, and skills its records name (the decoder
 * reports those).
 */
const commands: CommandSource = {
  builtin: () => ECHO_COMMANDS,
  dirs: ({ home, cwd }) => [commandsDir(home), ...(cwd === undefined ? [] : [underHome(cwd, ".echo/commands")])],
  parse(path, content) {
    const file = baseName(path);
    if (!file.endsWith(".md") || file.startsWith(".")) return undefined;
    const name = file.slice(0, -3);
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) return undefined;
    const description = utf8Decode(content)
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "");
    return { name, ...(description === undefined ? {} : { description }), source: "user" };
  },
};

export const echo = defineAgent({
  id: "echo",
  name: "Echo",
  manifest: { supported: { min: "1.0.0", below: "2.0.0" }, tested: ["1.0.0"] },
  capabilities: {
    "session.meta@1": { requires: [] },
    "session.adopt@1": { requires: [] },
    "session.prompt@1": { requires: ["terminal.write", "input:prompt"] },
    "session.queue@1": { requires: ["terminal.write", "hook:Stop", "input:prompt"] },
    "session.queue_edit@1": { requires: ["terminal.write", "hook:Stop", "input:prompt"] },
    "session.steering@1": { requires: ["terminal.write", "hook:UserPromptSubmit", "input:steer"], params: { joins: "immediate" } },
    "session.interrupt@1": { requires: ["terminal.write", "input:interrupt"] },
    "session.rewind@1": { requires: ["terminal.write", "input:rewind"], params: { files: false } },
    // From an earlier turn: the fork rewinds its new process (`/rewind`).
    "session.fork@1": { requires: ["agent.launch"], params: { at_turn: true } },
    "session.config@1": { requires: ["terminal.write", "input:set_config"] },
    "session.commands@1": { requires: ["terminal.write", "input:command"] },
    "session.actions@1": { requires: ["terminal.write", "input:action"] },
    "session.todos@1": { requires: [] },
    "session.status@1": { requires: [] },
    "stream.delta@1": { requires: [] },
    "input.mentions@1": { requires: ["input:prompt"] },
    "input.attachments@1": { requires: ["terminal.write", "input:prompt"], params: { images: true, files: true, max_bytes: 10 * 1024 * 1024, max_count: 4 } },
    "interaction.permission@1": {
      requires: {
        any: [
          ["hook_hold:PermissionRequest", "input:respond"],
          ["screen", "terminal.write", "input:respond"],
        ],
      },
      params: { accepts_reason: true },
    },
    "interaction.question@1": { requires: ["terminal.write", "input:respond"], params: { multi_select: true, multi_question: true, free_text: true, skip_questions: true } },
    "interaction.form@1": { requires: ["terminal.write", "input:respond"] },
    "interaction.edit_input@1": { requires: ["hook_hold:PermissionRequest", "input:respond"] },
    "interaction.release@1": { requires: [] },
    "item.full_content@1": { requires: [] },
    "history.fold@1": { requires: [] },
    "sync.filter@1": { requires: [] },
    "terminal.view@1": { requires: ["terminal.read"] },
    "terminal.input@1": { requires: ["terminal.write"] },
  },
  forms: {
    terminal: {
      version: { from: "launch" },
      sources: {
        hooks,
        transcript: { roots: ({ home }) => [sessionsDir(home)] },
        osc: { answerProbe: true },
        screen: {
          rules: "1",
          parser: () => ({
            parse(screen) {
              for (const line of screen.lines) {
                const match = DIALOG.exec(line);
                if (match) {
                  return {
                    dialog: {
                      id: match[1]!,
                      rule: "permission@1",
                      kind: "permission",
                      prompt: line,
                      options: [
                        { id: "allow", label: "Allow", keys: ["y"], kind: "allow_once" },
                        { id: "always", label: "Always allow", keys: ["a"], kind: "allow_always", persists: true },
                        { id: "deny", label: "Deny", keys: ["n"], kind: "deny" },
                      ],
                    },
                    input: { ready: false },
                  };
                }
              }
              const last = screen.lines.filter((l) => l !== "").at(-1) ?? "";
              const rows = screen.lines.flatMap((line) => (line.startsWith("queued: ") ? [line.slice(8)] : []));
              const steering = screen.lines.flatMap((line) => (line.startsWith("steering: ") ? [line.slice(10)] : []));
              const typed = last.startsWith(">") ? last.slice(1).trim() : undefined;
              return {
                ...(rows.length || steering.length ? { queue: { rows, steering, ...(screen.lines.includes("queue clipped") && { clipped: true as const }) } } : {}),
                ...(typed === undefined ? {} : { input: { ready: true, empty: typed === "", ...(typed === "" ? {} : { text: typed }) } }),
                busy: last.includes("working"),
              };
            },
          }),
        },
      },
      decoder: ({ name }) => echoDecoder(name),
      input: {
        // The bridge writes file references and staged attachments into the text as `@path`.
        prompt: (_ctx, { text, queue }) => pasteAndSubmit(text, queue ? { submit: ["tab"] } : {}),
        editQueue: (_ctx, { texts, action }) => recalledDraft(texts, { ...(action === "return" ? {} : { edit: "up" }), submit: action === "promote" }),
        steer: (_ctx, { text }) => typeLine(text),
        interrupt: () => interruptSafely({ keys: ["escape"] }),
        respond: (_ctx, request) => {
          const { interaction } = request;
          if (interaction.kind === "question") {
            if (request.action === "decline" || request.action === "cancel") return typeLine(`answer ${request.action}`);
            return typeLine(`answer ${JSON.stringify(request.answers ?? [])}`);
          }
          if (interaction.kind === "form") return typeLine(`answer ${JSON.stringify(request.values ?? {})}`);
          const option = interaction.options.find((o) => o.id === request.option);
          const decision: HookDecision =
            request.edited_input !== undefined
              ? { kind: "allow", updated_input: request.edited_input }
              : option?.kind.startsWith("deny")
                ? { kind: "deny", ...(request.reason === undefined ? {} : { reason: request.reason }) }
                : { kind: "allow" };
          // The dialog's own options carry their keys; one the screen does not show cannot be pressed.
          const shown = request.option === undefined ? undefined : interaction.options.some((o) => o.id === request.option);
          const byKeys = shown ? answerDialogByOption({ option: request.option!, ...(request.allow_persist ? { allowPersist: true } : {}) }) : refuse("unexpected", "no key for this option");
          return answerViaHook(interaction.id, decision, byKeys);
        },
        set_config: (_ctx, { id, value }) => typeLine(`/config ${id} ${value}`),
        command: (_ctx, { name, args }) => pasteAndSubmit(`/${name}${args === undefined ? "" : ` ${args}`}`),
        action: (_ctx, { action }) => pasteAndSubmit(`/${action.kind}`),
        rewind: (_ctx, { to, resend }) => (resend ? sequence(typeLine(`/rewind ${to}`), typeLine(resend.text)) : typeLine(`/rewind ${to}`)),
        exit: () => typeLine("/exit"),
      },
      history,
      commands,
      launch: (request) => {
        const args: string[] = [];
        if (request.hooks) {
          const hookArgs = hooks.launchArgs!(request.hooks, { abp_session: request.abp_session, ...(request.native_session === undefined ? {} : { native_session: request.native_session }) });
          if (!hookArgs.ok) return hookArgs;
          args.push(...hookArgs.value);
        } else {
          args.push("--session", request.native_session ?? request.abp_session);
        }
        if (request.mode === "resume") args.push("--resume");
        for (const [key, value] of Object.entries(request.config ?? {})) args.push("--config", `${key}=${value}`);
        return ok({ program: "echo-agent", args: [...args, ...(request.args ?? [])], env: { ...request.env } });
      },
      rewindPlan: () => ({ files: [] }),
      terminal: { answer: {} },
    },
  },
});

export default echo;
