import { expect, test } from "bun:test";
import { resolveProfile } from "@agent-bridge/adapter";

import { shell } from "../src/index.js";

test("the shell has the terminal plane and bridge metadata, whatever its version", () => {
  const profile = resolveProfile(shell, { form: "terminal", terminal_readable: true, terminal_writable: true });
  expect(profile.status).toBe("supported");
  expect(Object.keys(profile.capabilities).sort()).toEqual(["session.meta@1", "terminal.input@1", "terminal.view@1"]);
  expect(profile.withheld.every((w) => w.reasons.includes("not_supported_by_agent"))).toBe(true);
  const spec = shell.forms.terminal.launch!({ abp_session: "s", mode: "new", config: { shell: "/bin/sh" } });
  expect(spec.ok && [spec.value.program, spec.value.args]).toEqual(["/bin/sh", ["-l"]]);
});

test("a command launch setting runs once in the login shell", () => {
  const spec = shell.forms.terminal.launch!({ abp_session: "s", mode: "new", config: { shell: "/bin/zsh", command: "bun test; echo $?" } });
  expect(spec.ok && [spec.value.program, spec.value.args]).toEqual(["/bin/zsh", ["-l", "-c", "bun test; echo $?"]]);
});

test("the shell to start comes from the launch request: its setting, else SHELL in its environment, else /bin/sh; never the literal $SHELL", () => {
  const program = (request: Partial<Parameters<NonNullable<typeof shell.forms.terminal.launch>>[0]>) => {
    const spec = shell.forms.terminal.launch!({ abp_session: "s", mode: "new", ...request });
    return spec.ok ? spec.value.program : spec.error;
  };
  expect(program({ config: { shell: "/usr/bin/zsh" }, env: { SHELL: "/bin/bash" } })).toBe("/usr/bin/zsh");
  expect(program({ env: { SHELL: "/bin/bash" } })).toBe("/bin/bash");
  expect(program({ config: { shell: " " }, env: { SHELL: "" } })).toBe("/bin/sh");
  expect(program({})).toBe("/bin/sh");
});
