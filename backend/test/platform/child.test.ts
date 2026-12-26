import { expect, test } from "bun:test";

import { spawnChild } from "../../src/platform/child.js";

/** Runs a shell line and answers what it wrote, once it is said to have ended. */
async function ran(script: string) {
  const written: string[] = [];
  const ended = Promise.withResolvers<number>();
  spawnChild(
    { program: "/bin/sh", args: ["-c", script], cwd: "/", env: { PATH: "/usr/bin:/bin" }, maxLineBytes: 100 },
    { line: (line) => written.push(line), error: (line) => written.push(`error: ${line}`), exit: ended.resolve },
  );
  return { code: await ended.promise, written };
}

test.skipIf(process.platform === "win32")("a child has ended once its output is read, the last line without a line feed too", async () => {
  expect(await ran("echo one; echo two >&2; printf three; exit 3")).toEqual({ code: 3, written: expect.arrayContaining(["one", "error: two", "three"]) });
});

test.skipIf(process.platform === "win32")("a process the child leaves behind does not keep it from ending", async () => {
  const { code, written } = await ran("sleep 60 & echo $!");
  process.kill(Number(written[0]), "SIGKILL");
  expect(code).toBe(0);
  expect(written).toHaveLength(1);
});
