// Content installed once in a new topic directory.
const instructions = `# Topic: <topic name>

A topic is ongoing work: one main session and the sessions it sends out, on any device and in any repository. This folder is its main repository. These instructions are for the main session, which the user talks to and which answers for the whole. A session it sent out does only its own task.

## Lead
- Settle what the user wants and what counts as done. Find out what you can yourself, and ask only what is the user's to decide. Meanwhile go on with everything that does not depend on the answer.
- Accept a result only on evidence, such as test output or the changes themselves. Send back what falls short.
- Tell the user the conclusions, and list separately what they have to decide.

## Divide
- Do small work yourself, and work you have to keep discussing with the user. Give other work whole to one session.
- Open more sessions only for parts that can run at the same time and are each large enough to be worth it. Start them together. If they share an interface, settle it first. If they change the same repository, give each its own worktree.
- Steps that wait for each other, need the same background or change the same files stay in one session, even when the user lists them one by one.
- Every session starts without your context and costs tokens to brief, to read in and to check. When in doubt, use fewer.
- Follow-ups go to the session that already knows the subject.

## Send out
- \`cove create\` starts a session, \`cove send\` follows up, \`cove topic get\` shows them all. See the \`cove\` skill.
- A session sees neither this folder nor your conversation with the user. Give it the goal, the background, what is already decided, the limits, what counts as done and what to hand back. Tell it to hand back without merging or publishing unless you say otherwise. Files come back with \`cove send --file\`.
- Cove tells you when it finishes, fails or needs an answer. End your turn instead of waiting or checking. Add \`--report off\` when you do not need the result.

## Record
- Keep \`progress.md\` good enough for another main session to take over from: where things stand, what is waiting, what was decided and where finished work is. Only the latest state, in the user's language, without passwords or tokens. Update it when something changes, and commit if this folder is a git repository.
- Read it first when you start, and after your context is cleared or compacted.

## Agreements
The user's lasting requirements for this topic. Add them here when the user states them. They take precedence over everything above.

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
