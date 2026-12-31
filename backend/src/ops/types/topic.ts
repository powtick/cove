// Topics: a main session together with the sessions it sent out, named by the user (docs/architecture/topics.md).
// Not the topics of `_cove/watch` (define.ts), which are what a client subscribes to.
import { TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { TOPIC_NAME_MAX_CHARS, TOPIC_REPO_NOTE_MAX_CHARS } from "../../shared/constants.js";
import { Id, Version } from "./common.js";

export const TopicNameSchema = z.string().trim().min(1).max(TOPIC_NAME_MAX_CHARS).describe("What the user calls it. Two topics may share a name.");

export const TopicRepoInputSchema = z.object({ device: Id, workspace: Id, note: z.string().trim().max(TOPIC_REPO_NOTE_MAX_CHARS).optional() });
export type TopicRepoInput = z.infer<typeof TopicRepoInputSchema>;

export const TopicRepoSchema = TopicRepoInputSchema.extend({
  device_name: z.string(),
  path: z.string(),
  name: z.string(),
  removed: z.boolean().describe("The project is no longer registered. For connectivity see Device.node.online."),
});
export type TopicRepo = z.infer<typeof TopicRepoSchema>;

export const TopicHomeSchema = z.object({
  device: Id,
  device_name: z.string(),
  ready: z.boolean(),
  workspace: Id.optional(),
  path: z.string().optional().describe("Absolute path when ready."),
  files: Id.optional().describe("Opaque file-panel target. Use in the session field of fs/* with the absolute path, independently of the main session."),
});
export type TopicHome = z.infer<typeof TopicHomeSchema>;

export const SessionTopicSchema = z
  .object({
    id: Id,
    name: z.string(),
    repo: z.string().optional().describe("Checkout of the main session, on the destination list."),
    home: TopicHomeSchema.optional(),
    repos: z.array(TopicRepoSchema).optional(),
    main_session: Id.describe("The session the user talks to. It can be closed while the topic goes on."),
    open: z.int().nonnegative().describe("Its sessions that are not closed, the main one included."),
    waiting: z.int().nonnegative().describe("Those of them that wait for the user."),
    closed: z.int().nonnegative(),
    version: Version,
    created_at: TimestampSchema,
    updated_at: TimestampSchema.describe("Last renamed, given another main session or saved with a repository list."),
  })
  .describe("A main session and the sessions it sent out, directly or not. Which sessions are in it: `CoveSession.topic`.");
export type SessionTopic = z.infer<typeof SessionTopicSchema>;

export const TopicMemberSchema = z
  .object({
    id: Id,
    name: z.string().optional().describe("The name it is addressed by."),
    title: z.string().optional(),
    main: z.boolean(),
    parent: Id.optional().describe("The session of this topic that sent it out. Absent at the outermost level."),
    status: z.enum(["working", "waiting", "failed", "idle", "closed"]),
    agent: z.string().describe("ABP agent id."),
    device: z.string().describe("The device's name."),
    repo: z.string().optional().describe("The repository's or directory's name."),
    branch: z.string().optional(),
  })
  .describe("A session of a topic, in brief.");
export type TopicMember = z.infer<typeof TopicMemberSchema>;
