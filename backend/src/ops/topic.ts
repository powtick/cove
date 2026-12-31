// Topics (docs/architecture/topics.md §4). Only the App changes them: an agent never makes a topic, and what
// its session sends out joins the topic by itself. Reading them is open to agents.
import * as z from "zod";

import { defineOp } from "./define.js";
import { SESSION_OPS } from "./session.js";
import { Empty, Id, pageParams, SessionTopicSchema, TopicMemberSchema, TopicNameSchema, Version, watchedPage } from "./types/index.js";

const read = { module: "topics", callers: ["client", "cli"], milestone: "M8", audit: false } as const;
const write = { module: "topics", callers: ["client"], milestone: "M8", audit: true } as const;

const create = SESSION_OPS["session/create"];
const TopicResult = z.object({ topic: SessionTopicSchema });
const StartedResult = create.result.extend({ topic: SessionTopicSchema });

export const TOPIC_OPS = {
  "topic/list": defineOp({
    description: "The domain's topics, oldest first by default. Search by name or repository and use recent for newest activity first.",
    params: z.object({ query: z.string().optional(), recent: z.boolean().optional(), agents_only: z.boolean().optional(), ...pageParams }),
    result: watchedPage(SessionTopicSchema),
    ...read,
    paged: true,
    topic: "session_topics",
  }),
  "topic/get": defineOp({
    description: "One topic with all its sessions, closed ones included: each followed by the ones it sent out, the main session first.",
    params: z.object({ topic: Id.describe("On the CLI, an id or a name.") }),
    result: z.object({ topic: SessionTopicSchema, sessions: z.array(TopicMemberSchema) }),
    ...read,
  }),
  "topic/start": defineOp({
    description: "Opens a session as `session/create` does and makes a topic of it. Without a session there is no topic.",
    params: create.params.extend({ topic_name: TopicNameSchema }),
    result: StartedResult,
    errors: create.errors,
    ...write,
  }),
  "topic/create": defineOp({
    description:
      "Makes a topic of a session, open or closed, together with every session it sent out before and those it took over from. One that already is in a topic answers `conflict` with that topic; what it sent out into other topics stays there.",
    params: z.object({ session: Id, name: TopicNameSchema }),
    result: TopicResult,
    ...write,
  }),
  "topic/replace": defineOp({
    description:
      "Opens a session as `session/create` does and puts it in the place of the main one, which is closed and stays in the topic. When `replaces` is not the main session any more nothing is opened: `conflict` with the topic as it is. When another device was faster while it opened, the same, and the new session stays in the topic as an ordinary one.",
    params: create.params.extend({ topic: Id, replaces: Id.describe("The main session as last read.") }),
    result: StartedResult,
    errors: create.errors,
    ...write,
  }),
  "topic/rename": defineOp({
    description: "Renames a topic.",
    params: z.object({ topic: Id, name: TopicNameSchema, version: Version }),
    result: TopicResult,
    ...write,
  }),
  "topic/dissolve": defineOp({
    description:
      "Takes a topic away. Its sessions stay as they are, or with `close_sessions` the hub closes them one after the other, the main one first; one on a device out of reach is closed once it is back.",
    params: z.object({ topic: Id, close_sessions: z.boolean() }),
    result: Empty,
    ...write,
  }),
} as const;
