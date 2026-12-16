/** A shortened background command result from agy 1.5.32. */
export const preview = "first line\n…<truncated 20416 of 30308 bytes from the middle of the output>\nlast line";

export function truncatedResult(exitCode: number) {
  return `The tool's output was truncated due to being too long. You can find the full output in a file at file:///path/to/user/.system_generated/steps/2/output.txt.

Here is a preview with the middle of the output truncated:
Duration: 14s
Command exited with code ${exitCode}.

Command output:
${preview}`;
}
