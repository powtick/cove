// Directories and worktrees on a device, as the node reports them and clients list them.
import * as z from "zod";

export const WorktreeSchema = z
  .object({
    id: z.string(),
    name: z.string().describe("Its directory's name: what `cove create --worktree` finds it by."),
    path: z.string().describe("Absolute path on the node."),
    branch: z.string().optional(),
    detached: z.boolean().optional(),
    main: z.boolean().describe("The repository's main worktree."),
    uncommitted: z.int().nonnegative().optional().describe("Files with uncommitted changes."),
    live_sessions: z.int().nonnegative(),
  })
  .describe("A checkout of a repository on a node.");
export type Worktree = z.infer<typeof WorktreeSchema>;

export const CoveWorkspaceSchema = z
  .object({
    id: z.string().describe("The ABP workspace id."),
    device: z.string(),
    home_name: z.string().optional().describe("Current topic name or last name at dissolution, supplied by the hub."),
    home_topic: z.string().optional().describe("Topic id when this workspace is a topic home. Exclude it from repository pickers."),
    position: z.int().nonnegative().optional().describe("Zero-based position in this device’s project list."),
    kind: z.enum(["git", "dir"]),
    name: z.string(),
    path: z.string().describe("Absolute path on the node."),
    repo: z.object({ name: z.string().optional(), identity: z.string().optional() }).optional(),
    worktrees_dir: z
      .string()
      .optional()
      .describe("Where its new worktrees go, absolute: `<the device's worktree root>/<the repository's directory>`; a new one is `<worktrees_dir>/<name>`. Only on a git repository."),
    worktrees: z.array(WorktreeSchema),
  })
  .describe("A repository or plain directory registered on a node (`Workspace` in the docs).");
export type CoveWorkspace = z.infer<typeof CoveWorkspaceSchema>;
