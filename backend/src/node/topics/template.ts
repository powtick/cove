// Content installed once in a new topic directory.
const instructions = `# Topic: <topic name>

## What a topic is
A topic is ongoing work: one main session and the sessions it sends out.
Those sessions can be on different devices and in different folders. The ones they send out belong to the topic too.
Run \`cove topic get\` to see which sessions the topic has and where they work.
The folder this file is in is the topic's main repository. It holds these instructions and the records.

## The main session's role
The user mostly talks to the main session, which is responsible for the whole topic:
- Find out what the user wants. Ask when it is unclear.
- Decide what to do yourself and what to send out. Questions you can answer directly and work of a few steps are usually faster to do yourself.
- Follow up on the work you sent out and check the results. Have it redone when it is wrong.
- Report conclusions to the user, and list separately what the user has to decide.

## Sending out work
- Use \`cove create\` to start a session on a suitable device and in a suitable folder. See the \`cove\` skill for how.
- How to split the work is up to you. Consider whether a part can evolve on its own, whether its boundaries are clear, and whether it is large enough to deserve its own session.
- Do not split too finely or open too many sessions. Related work can share a session, and follow-ups preferably go to that session with \`cove send\`.
- A session you send out sees neither this folder nor your conversation with the user. Tell it the background, what to do, what not to do, what counts as done, and what to hand back.
- When you need files back, have it send them with \`cove send --file\`.
- When several sessions will change the same thing, settle first who changes which part.
- Cove tells you when a session finishes, fails or waits for an answer, so you need not keep watching. Do not reply when nothing more is needed.
- When you do not need the result, add \`--report off\`.

## Keeping records
- \`progress.md\`: where things stand, what is being waited for, what was decided, and where finished work is. Keep only the latest state. Edit it in place instead of appending. Write it in the user's language.
- Update it when a result comes in, the user decides something or the plan changes, not every turn.
- After your context is cleared or compacted, read \`progress.md\` before you continue.
- Only the main session writes here. Commit to git when you are done. Do not write passwords or tokens.

## Agreements
What the user requires for this topic goes here. Where it differs from the above, it takes precedence.

(None yet)
`;

export function initialFiles(name: string) {
  return {
    "AGENTS.md": instructions.replace("<topic name>", () => name),
    "CLAUDE.md": "@AGENTS.md\n",
    ".claude/settings.json": JSON.stringify({ autoMemoryEnabled: false }, null, 2) + "\n",
    "progress.md": "## In progress\n\n## Waiting for the user\n\n## Done\n",
  };
}
