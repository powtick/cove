// Directories and files of a device, for the new-session picker and the file panel (docs/architecture/api.md §3.3).
// Paths are absolute on the node; the node resolves symlinks and refuses its secret paths (`path_denied`).
import { openEnum, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { FS_SEARCH_DEFAULT_LIMIT, PAGE_MAX_LIMIT } from "../shared/constants.js";
import { defineOp } from "./define.js";
import { Empty, Id, page, pageParams, RequestId } from "./types/index.js";

const Path = z.string().min(1).describe("Absolute path on the node.");
const GitMark = openEnum(["A", "M", "D", "U"], "Git status of a path: added, modified, deleted, untracked.");
const FileVersion = z.string().describe("sha256 of the file's content.");

const BrowseEntry = z.object({ name: z.string(), is_repo: z.boolean() });
const Drive = z.object({
  path: z
    .string()
    .regex(/^[A-Z]:\\$/)
    .describe("Windows drive root."),
});
const WorkspaceId = Id.optional().describe("The registered workspace at this directory on the selected device.");
const RealPath = { real_path: Path.optional() };
export const NodeBrowseResultSchema = page(BrowseEntry.extend(RealPath)).extend({ path: Path, drives: z.array(Drive.extend(RealPath)).optional() });

const near = { callers: ["client"], audit: false } as const;

export const FS_OPS = {
  "fs/browse": defineOp({
    description: "Lists directories for Import Project, starting at home. On Windows the first home page includes available drive roots (`drives`).",
    params: z.object({ device: Id, path: z.string().optional(), ...pageParams }),
    result: page(BrowseEntry.extend({ workspace: WorkspaceId })).extend({
      path: Path,
      workspace: WorkspaceId,
      drives: z
        .array(Drive.extend({ workspace: WorkspaceId }))
        .optional()
        .describe("Available drive roots on the first home page of a Windows node."),
    }),
    errors: ["path_denied", "host_unreachable"],
    callers: ["client"],
    paged: true,
    milestone: "M7",
    audit: false,
  }),
  "fs/search": defineOp({
    description: "Files and directories for `@` in the input box, walking the session folder (`.git` and entries matched by `.gitignore` files skipped). Only the first `limit`.",
    params: z.object({ session: Id, query: z.string(), limit: z.int().min(1).max(PAGE_MAX_LIMIT).optional().describe(`Default ${FS_SEARCH_DEFAULT_LIMIT}.`) }),
    result: z.object({ items: z.array(z.object({ path: Path, kind: openEnum(["file", "dir"], "What the path is.") })) }),
    errors: ["host_unreachable"],
    ...near,
    milestone: "M1",
  }),
  "fs/list": defineOp({
    description: "One directory of the file panel.",
    params: z.object({ session: Id, path: Path, only_changed: z.boolean().optional(), ...pageParams }),
    result: page(
      z.object({
        name: z.string(),
        path: Path,
        kind: openEnum(["file", "dir", "link"], "What the entry is."),
        size: z.int().nonnegative().optional(),
        mtime: TimestampSchema,
        git: GitMark.optional(),
        has_changes: z.boolean().optional().describe("A directory with changed files inside."),
      }),
    ),
    errors: ["path_denied", "host_unreachable"],
    ...near,
    paged: true,
    milestone: "M6",
  }),
  "fs/read": defineOp({
    description: "Reads a file in chunks. Text over the reported fs_edit_max_bytes (32 MiB) is view-only; a NUL byte in the first 8 KB means binary (use `fs/download`).",
    params: z.object({ session: Id, path: Path, offset: z.int().nonnegative().optional(), length: z.int().min(1).optional() }),
    result: z.object({
      content_base64: z.base64(),
      total_bytes: z.int().nonnegative(),
      version: FileVersion,
      binary: z.boolean(),
      editable: z.boolean(),
      fs_edit_max_bytes: z.int().positive().optional().describe("This node’s limit for whole-file previews and edits."),
      eof: z.boolean(),
    }),
    errors: ["path_denied", "host_unreachable"],
    ...near,
    milestone: "M6",
  }),
  "fs/write_chunk": defineOp({
    description: "Stages consecutive UTF-8 bytes for one save. Omit upload at offset zero. Only fs/write can publish a complete upload.",
    params: z.object({ session: Id, path: Path, upload: Id.optional(), total_bytes: z.int().positive(), offset: z.int().nonnegative(), content_base64: z.base64() }),
    result: z.object({ upload: Id, offset: z.int().positive() }),
    errors: ["file_too_large", "read_only_path", "path_denied", "rate_limited", "host_unreachable"],
    ...near,
    milestone: "M6",
  }),
  "fs/write": defineOp({
    description: "Writes a text file from exactly one of text or a completed upload. `base_version: null` creates it. Paths outside the home directory are read-only.",
    params: z
      .object({ request_id: RequestId, session: Id, path: Path, text: z.string().optional(), upload: Id.optional(), base_version: FileVersion.nullable() })
      .refine(({ text, upload }) => (text === undefined) !== (upload === undefined), "Supply either text or upload"),
    result: z.object({ version: FileVersion }),
    errors: ["file_changed", "file_exists", "file_too_large", "read_only_path", "path_denied", "host_unreachable"],
    ...near,
    milestone: "M6",
    audit: true,
  }),
  "fs/trash": defineOp({
    description: "Moves a file or directory to the trash.",
    params: z.object({ session: Id, path: Path }),
    result: Empty,
    errors: ["read_only_path", "path_denied", "host_unreachable"],
    ...near,
    milestone: "M6",
    audit: true,
  }),
  "fs/download": defineOp({
    description: "Prepares a download (binary, large, image, PDF); then `GET /fs/downloads/{download}`.",
    params: z.object({ session: Id, path: Path }),
    result: z.object({ download: Id, size: z.int().nonnegative(), mime: z.string(), expires_at: TimestampSchema }),
    errors: ["path_denied", "host_unreachable", "rate_limited", "attachment_too_large"],
    ...near,
    milestone: "M6",
  }),
  "fs/watch": defineOp({
    description: "Watches one open directory or file (not recursive); changes come as `_cove/fs/changed`.",
    params: z.object({ session: Id, path: Path }),
    result: z.object({ watch: Id }),
    errors: ["path_denied", "host_unreachable"],
    ...near,
    milestone: "M6",
  }),
  "fs/unwatch": defineOp({
    description: "Stops a watch.",
    params: z.object({ watch: Id }),
    result: Empty,
    ...near,
    milestone: "M6",
  }),
  "fs/git_status": defineOp({
    description: "Changed paths of the session's repository.",
    params: z.object({ session: Id, ...pageParams }),
    result: page(z.object({ path: Path, status: GitMark })).extend({ branch: z.string().optional() }),
    errors: ["not_a_repo", "host_unreachable"],
    ...near,
    paged: true,
    milestone: "M6",
  }),
  "fs/git_diff": defineOp({
    description: "Changes of one file against HEAD.",
    params: z.object({ session: Id, path: Path }),
    result: z.object({
      hunks: z.array(z.object({ old_start: z.int().nonnegative(), old_lines: z.int().nonnegative(), new_start: z.int().nonnegative(), new_lines: z.int().nonnegative(), lines: z.array(z.string()) })),
      untracked_version: FileVersion.optional().describe("All lines of this version are new. Reuse the matching file read instead of downloading a second copy."),
    }),
    errors: ["not_a_repo", "path_denied", "host_unreachable"],
    ...near,
    milestone: "M6",
  }),
} as const;
