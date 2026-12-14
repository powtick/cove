/**
 * Template for a new agent adapter.
 *
 * Copy this directory to `adapters/<agent>/`, rename the package in
 * `package.json` to `@agent-bridge/adapter-<agent>`, and work through the
 * TODOs. Everything about the agent goes into this one `defineAgent` call;
 * if you find yourself changing code outside `adapters/<agent>/` and
 * `fixtures/<agent>/` (other than adding a capability card), the contract is
 * missing something: raise it separately. See `adapters/README.md`.
 *
 * This template is compiled with the rest of the repository but registered
 * nowhere.
 */

import { ABP_SESSION_ENV, defineAgent, interruptSafely, nullDecoder, pasteAndSubmit, underHome } from "@agent-bridge/adapter";
import { ok } from "@agent-bridge/protocol";

// TODO: the agent id: lowercase letters, digits and `-`. It names the
// fixture directory (`fixtures/<agent>/`) and is shown to users.
const AGENT_ID = "template";

/** TODO: bump whenever decoded output changes, so stored entries show which decoder made them. */
export const DECODER_VERSION = "0.0.0";

export const template = defineAgent({
  id: AGENT_ID,
  // TODO: the agent's display name.
  name: "Template Agent",
  // TODO: the version range you mean to support, and every version with recorded fixtures.
  manifest: {},
  // TODO: one entry per capability whose recorded scenarios pass, with what
  // it depends on; `any` lists alternatives, `when` adds fact conditions:
  //   "session.steering@1": { requires: ["terminal.write", "hook:<PromptEvent>", "input:steer"], params: { joins: "immediate" } },
  //   "interaction.permission@1": { requires: { any: [["hook_hold:<Event>", "input:respond"], ["screen", "terminal.write", "input:respond"]] } },
  // `input:*` requirements also imply the session can take input. Leave a
  // capability out until its scenarios pass; undeclared ones are withheld as
  // `not_supported_by_agent`.
  capabilities: {
    "terminal.view@1": { requires: ["terminal.read"] },
    "terminal.input@1": { requires: ["terminal.write"] },
  },
  forms: {
    // TODO: keep the forms the agent offers, delete the others.
    terminal: {
      // TODO: where the version comes from (`launch`, a `transcript` field, or the `screen`).
      version: { from: "launch" },
      sources: {
        // TODO: `hooks`: the hooks the agent must call, the complete
        // configuration for them, install/uninstall into the agent's own
        // configuration file, launch arguments, and how to read a payload.
        // TODO: `transcript`: where the agent keeps its session record files.
        transcript: { roots: ({ home }) => [underHome(home, ".template/sessions")] },
        // TODO: `osc: { answerProbe: true }` if the agent reports status with OSC 7501.
      },
      // TODO: decode raw records into events; start from your NOTES.md and the fixtures.
      decoder: () => nullDecoder(DECODER_VERSION),
      // TODO: a screen parser if dialogs or the input box must be read from the screen.
      input: {
        // TODO: adjust to how the agent takes input; delete what it cannot do.
        steer: (_ctx, { text }) => pasteAndSubmit(text),
        interrupt: () => interruptSafely({ keys: ["escape"] }),
      },
      // TODO: the command line, including how hooks and a session id are passed at launch.
      launch: (request) => ok({ program: "template-agent", args: [...(request.args ?? [])], env: { ...request.env, [ABP_SESSION_ENV]: request.abp_session } }),
      // TODO: which terminal queries the product's emulator must not answer.
      terminal: { answer: {} },
    },
    // TODO: structured forms (`sdk`, `appServer`, `acp`): `launch`, `framing`,
    // usually a `handshake`, a `decoder`, and `input` built from `rpcRequest`
    // or `sendMessage`.
  },
});

export default template;
