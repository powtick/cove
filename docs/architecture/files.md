# Files pane

This document defines the files pane: how both clients browse, preview and modify files on the session's device, how wide the scope is, which read and write operations exist on the node, and how changes are marked by git. Layout, colors and motion belong to [design/](../../design/README.md); how operations are authorized and registered is in [operations.md](operations.md).

## 1. How each client does it

A [topic home](topics.md) supplies an opaque `home.files` target in the session field. The hub checks that the topic still uses that device. The node adds the canonical home as a root constraint for the entire operation, including link resolution and write rechecks.

Files are on the node, and clients connect only to the hub. Viewing and modifying files are operations on the node, forwarded by the hub and passing through the gateway like any other operation: authorization, audit.

- **Desktop**:
  - lives in the right-hand panel, sharing it with the plan reader;
  - the editor is CodeMirror 6. Clicking a file link in a reply opens it in the same panel positioned at the line. The composer's `@` uses `fs/search` to complete within the session directory, and does not follow the directory the files pane has navigated to.
  - the panel keeps its expanded state, file and unsaved content per domain and session. When navigating away or closing, it releases the watch, and on returning or reconnecting it resubscribes on the current connection. Leaving the domain clears it all.
- **Phone**:
  - native preview with syntax highlighting;
  - tapping "Edit" switches to the system text view (UITextView), and tapping "Done" saves.
- **File previews** use authorized session reads and attachment downloads. Both clients draw Markdown, tables, JSON, pictures, PDF, source, HTML and Mermaid locally. [File page rules](../../design/files.md#7-the-file-page) cover the views and language picker.
- **HTML** runs in an opaque `allow-scripts` sandbox. Scripts, including CDN libraries, can make network requests from the viewing device. The shared renderer parses the source inertly, removes navigation targets and nested frames, and inlines static relative pictures (including `srcset`), linked styles and scripts from the session folder. CSS imports are removed. Runtime requests have no workspace base URL. A leading slash starts there and a style sheet resolves images from its own folder. Attachments have no local folder. Right after the policy, before any page script, it adds the in-page stand-ins for features an opaque origin refuses (`STAND_INS` in `files/sandbox.ts`), and the sandbox and policy stay as they are. The budget is 60 resources per HTML page or 24 pictures for Markdown, 8 MiB each and 24 MiB total including repeated insertions.
  - Desktop loads a fixed `file-preview.html` shell. A separate document keeps the app's build-time CSP in force on the app while the sandbox applies its own policy before any page code runs. The main process checks the initiating frame token when loading the shell and PDF blobs, allows the built-in PDF viewer and blocks navigation by the preview. The app's frame policy lets HTTP(S) navigation reach the main process, which cancels it before loading. A frame blocked earlier by Chromium's CSP would replace the preview with an error page. Scripts and connections in the app document remain restricted to the app. The preload bridge is exposed only in the main frame.
  - iPhone uses a non-persistent `WKWebView`, blocks navigation and runs the bundled renderer in a separate `WKContentWorld`. `FilePreviewPolicy` permits only the initial shell and the HTML child document. Only the main frame in the renderer’s named world can ask `relatedFile` for a neighbor. `scripts/gen-file-page.ts` generates the renderer and pinned Mermaid bundle in `apple/App/FilePage/`.
  - Mermaid uses strict mode, with network access blocked by the desktop diagram policy and an iPhone content rule. Page JavaScript is off in the diagram web view. SVG is an image.
- **Opening elsewhere**: Quick Look, “Open” and download take a copy through the same download path as attachments ([design/files.md §8](../../design/files.md#8-attachments-and-opening-elsewhere)); the copy is never written back. On desktop the main process does all three (`main/open-with.ts`, `main/ipc.ts`): it streams the download to disk with progress and a cancel (`hubSaveFile`, `hubOpenFile`, `hubFileCancel`), asks Launch Services through `osascript` (JavaScript for Automation, no helper app) about an empty file of the same extension for its kind, its icon, the default app and the others, and opens a copy saved in Downloads under a free name with `com.apple.quarantine` set, in the default app (`shell.openPath`) or in one Launch Services listed (`open -a`). Names that `mayOpen` refuses (programs, installers, scripts, links, no extension) are never handed over, and HTML and SVG require confirmation. Desktop attachment previews use at most 64 MiB in memory and display up to 5 MiB of text. Streaming actions remain available above the limit. On iPhone, concurrent requests for the same saved version share a transfer. Cancelling the action suppresses presentation and permits an immediate retry. A shared request already in flight may finish.
- **Why these choices**:
  - CodeMirror 6 is the mainstream choice in comparable desktop products, supports per-need packaging and is small. Monaco is large and unusable on phones.
  - the phone does not run an editor inside a web view. The system text view comes with the input method, selection and find-and-replace; comparable products that let users edit files on a phone also use system text controls.

For project import the node expands the first component `~` to its own home in both `fs/browse` and `repo/add`. Absolute paths use the device’s separators. The browser opens a typed path only after a successful page read.

`repo/add` normally registers an existing directory. With `create: true` it opens the existing parent, checks the same allowed paths as import, creates the final directory exclusively and registers it without initializing Git. A name must be a single nonempty component other than `.` or `..`. Neither slash is allowed in a name. An existing entry yields `file_exists`. If registration fails, the node checks the parent and directory identities again and removes only its own still-empty directory.

On the import directory page, the hub fills in project ids for the current directory and each registered subdirectory. The node reports the verified real path for symlinks. Rows are sorted by directory name, a page is filled from after the cursor and one extra visible directory peeked at to decide whether there is a next page. Only rows to be returned on this page have Git marks looked up.

On the first home page a Windows node also probes drive roots A through Z under the node's two-operation limit. At the shared deadline the node drops queued probes and returns the roots it could open and verify in time, in letter order. A probe still waiting on a drive keeps its slot until it finishes. The hub matches these roots to projects by real path in the same query and sends the drive letters to clients. Entering or importing a drive checks the path again.

The directory browser requires the node's shared file limiter for every page and every drive probe. One page shares the resolution of the home directory and protected paths. Each probed subdirectory separately verifies its real path, device number and open directory handle. The node rechecks parent directory identity and protected paths before probing and before returning the page. If they change, it discards the whole page and returns `path_denied`. The next request resolves again.

The macOS directory chooser requests the relevant system file access only when the user actually enters a directory, and does not probe on behalf of Git marks in sibling protected directories. The listing likewise does not probe mount points across filesystems for Git marks. Protected directories and mount points can still appear in the listing for users to enter themselves; the path-denial rules are unchanged.

## 2. Scope: permissive, but not a security boundary

- **Can view**: the file tree looks inside the session directory (the session's cwd or worktree) and, when a link in a reply or a document names a folder elsewhere, inside that folder as a tree of its own (maintainer, 12-23). Neither client navigates upward or lists the parent of either. A file link that points outside the session directory opens that one file. The read/write scope on the node follows the items below and is not tightened because of it. The node lists a directory under its real path, so the clients place a linked folder by the paths it returns (macOS's `/tmp` is `/private/tmp`).
- **Can modify**: files inside the home directory can be modified; outside the home directory they are read-only.
- **Delete**: files deleted in the pane go to the trash, not deleted outright.
  - macOS moves them to the system trash;
  - Linux follows the freedesktop specification and uses `~/.local/share/Trash`;
  - Windows sends files and directories to the Recycle Bin through PowerShell (`Microsoft.VisualBasic.FileIO.FileSystem`).
- **Never openable**: the locations below cannot be listed, read or written, and always return `path_denied`.

  | What | macOS | Linux |
  |---|---|---|
  | SSH, cloud service and GPG keys | `~/.ssh`, `~/.aws`, `~/.gnupg` | Same |
  | Keychains | `~/Library/Keychains` | `~/.local/share/keyrings` |
  | Browser profiles | `~/Library/Safari`, and directories of Chrome, Firefox and other browsers under `~/Library/Application Support/` | `~/.config/google-chrome`, `~/.config/chromium`, `~/.mozilla` |
  | Cove credentials and data | `~/.cove/node` (node credential, temporary settings files at launch), the hub data directory (master key, recovery key, certificate key) | Same |
  | Agent login credentials | files where agents store logins, such as `~/.codex/auth.json` | Same, plus `~/.claude/.credentials.json` |

  - the list is a per-platform constant in node code; to add another browser or agent, only add to this constant. Windows compares drive-letter and UNC paths case-insensitively and adds the Windows credential, vault and browser profile directories under `AppData` to the list.
  - the check first resolves the path to its real path (unwrapping symlinks too), then compares against the list and the home directory. So a link in a repository pointing at `~/.ssh` is equally unopenable.
- **This is not a security boundary**:
  - connecting to a session means the terminal, where any file can be read and written.
  - these restrictions only guard against slips: deleting a file by mistake, opening a private key on a phone, showing credentials on screen.

## 3. Read and write operations

The operations below are registered in the `ops/` table, with a `_cove/` prefix on the wire (such as `_cove/fs/read`). The hub authorizes first, then forwards to the session's node.

Each node admits two file operations at a time across sessions (`FS_MAX_IN_FLIGHT`). The file panel, directory browser, Git reads, project and worktree operations, watch setup and callbacks, and uploads of local attachments share one queue. Path checks and Git marker probes run sequentially within each operation. The node directory, outbox, session records and terminal host control stay independent so a pending permission dialog or an unreachable mount leaves worker threads available for them.

Requests wait in arrival order for up to 10 seconds (`FS_QUEUE_WAIT_MS`) before returning retryable `rate_limited`. Once work starts, neither a caller timeout nor a disconnect releases the slot. A download holds it through the last read and descriptor close, even after returning its ID. A watch keeps a queued batch for retry and combines further events while busy. Unwatch closes the watcher immediately.

After 5 seconds of execution (`FS_SLOW_MS`), the node logs one `file_operation_slow` warning with the operation, path and elapsed milliseconds. When that operation ends, `file_operation_finished` records its total duration at info level. Queue time is excluded.

| Operation | What it does |
|---|---|
| `fs/list` | Lists a directory, paginated (cursor per page plus a per-page limit); each item carries name, type, size, modification time and git status |
| `fs/read` | Chunked read (offset plus length), returning this chunk's content, the total file size, the version, `binary`, `editable` and the node's `fs_edit_max_bytes` |
| `fs/write_chunk` | Stages ordered bytes for a single session and path in node memory |
| `fs/write` | Commits one text string or completed upload against the version read. A null version creates a file |
| `fs/trash` | Moves the file to the trash |
| `fs/download` | Opens a one-time download address for binaries and large files (via the hub's HTTP, resumable) |
| `fs/watch`, `fs/unwatch` | Starts or stops watching an open directory or file |
| `fs/git_status` | Lists uncommitted changes in the repository (path plus A / M / D / U) |
| `fs/git_diff` | Which hunks of a file changed relative to HEAD; both the marks beside line numbers and the comparison shown on click come from here |

- **Paths**:
  - always absolute paths on the node, in its platform's syntax: POSIX paths, or on Windows drive-letter and UNC paths, which compare case-insensitively and accept either separator. The node reads and writes them natively (closing a file handle before replacing the file) and the hub joins and matches them by the device's platform.
  - every request the node receives re-resolves the real path and checks section 2's scope, not trusting client-side judgement.
  - `fs/search` walks the session folder with the file system alone, skipping `.git` and paths matched by `.gitignore` files; it does not need git; on a Windows node the query may use either separator.
- **Versions and conflicts**:
  - the version is the SHA-256 of the file content. Each chunk must match the first version and total size. The node caches the 128 most recently used digests by device, inode, size and nanosecond modification and change times. Each read checks these fields on the verified descriptor before and after reading and returns `conflict` if they changed mid-read. A save always streams a fresh hash for its version check. Successful writes clear the cache.
  - if the version does not match on write, it returns `file_changed` along with the current on-disk version. The client offers three choices:
    - **Reload**: abandon one's own changes and read the new content from disk;
    - **Overwrite anyway**: write again carrying the new version;
    - **Save as a copy**: write to a new file in the same directory.
  - writes first write a temporary file, then rename it over the original, keeping the original permissions.
  - when a desktop save's reply is lost, it keeps the request number and the submitted content, and checks the result with `request/get`. Content typed before the write is confirmed is still unsaved.
- **Text or binary**:
  - a null byte within the first 8 KB makes a file binary.
  - the phone shows invalid UTF-8 bytes in read-only text as replacement characters. Editable files are decoded strictly as UTF-8, and on failure editing is not entered, avoiding writing replacement characters back.
  - binaries are never shown as text: pictures and PDFs have their own views, and the rest show their name, kind and size with the open actions.
  - binaries always go through `fs/download`; content is not put in operation messages.
- **Download relay**: the node uploads in chunks from a verified file descriptor, and the hub stages it outside the backup directory. A complete read that arrives before the first chunk can be relayed in real time; after it lands on disk, Range resume is supported. Download numbers expire and become void. Staging has concurrency slots and a per-file size limit, proactively reclaims on expiry, and the hub clears leftovers on restart.
- **Desktop download** has the main process pop up the system save dialog. The renderer passes only the download number, domain, suggested file name and size. The main process fetches the file using that domain's credential over the pinned-public-key connection, streams it to a temporary file next to the target, and renames it only if the length matches.
- **File size and progress**. Both clients take the lower of the hub hello and node `fs/read` limits (`fs_edit_max_bytes`, 32 MiB). The hub reports 1 MiB for a node that gives no limit. Reads show progress by bytes and assemble the whole version before rendering or enabling edits. Text over the limit stays view-only, paged source. A write over the limit returns `file_too_large`. For an untracked file larger than one chunk, `fs/git_diff` returns `untracked_version`. The clients mark every saved line as new only if their version matches. The node stops `git diff` as soon as output exceeds 12 MiB. A tracked comparison exceeding 12 MiB in raw or JSON-escaped form omits its hunks to keep the connection open.
- **Large saves**. A 32 MiB string plus JSON escaping exceeds the 32 MiB WebSocket limit and the client's 16 MiB frame limit. Reads and large saves use at most `fs_chunk_bytes` (1 MiB raw) per call. Base64 keeps each chunk near 1.34 MiB on both links and through a relay, with a separate timeout per call. Small edits go directly as text. Larger edits stage ordered bytes via `fs/write_chunk`. The node keeps only chunks received, with four upload slots and two minutes of idle time per slot. A restart from offset zero without an upload ID replaces the previous upload for that session and path, even at capacity. Other requests for a full set of slots receive `rate_limited` with `retry_after_s` until the earliest expiry. Only a complete UTF-8 upload for the same session and path can be consumed by `fs/write`. That single operation checks the path and base version, replaces atomically and owns the save receipt. A lost staging acknowledgement leaves the file untouched.
- **Paged source**. The phone positions at the line from a reply link, stops once found, and automatically reads up to 10 pages (including the first). Beyond that it keeps reading as the user scrolls.
- **Watching**:
  - only directories and files open in a client are watched; the whole repository is not watched recursively.
  - when several clients open the same place, the hub merges it into one subscription. Each connection has its own watch number and can only cancel its own watches on that connection. The watch on the node is removed only when the last subscription leaves. Disconnects and archiving clear the corresponding subscriptions.
  - when a file changes it pushes only "which path changed", and clients come read it themselves; content does not travel with the push.
- **When git status refreshes**: at these moments the node reruns `git status` once:
  - opening the pane;
  - saving a file;
  - a watched change;
  - an agent turn ending.
- **Error names**: `file_changed`, `file_too_large`, `path_denied`, `not_found`. Naming rules are in [operations.md](operations.md#2-operation-table-ops).

## 4. Marking changes by git

Same as common code editors. The baseline is uncommitted changes: relative to HEAD, staged, unstaged and untracked all count. Both clients mark:

- **File names**:
  - a letter after the name: A added, M modified, D deleted, U untracked;
  - the file name itself also changes color;
  - deleted files still appear in their original position.
- **Folders**: a dot if anything inside changed.
- **Open files**:
  - line numbers mark added, modified and deleted lines, skipping context lines in unified diff hunks and the end-of-file newline notice.
  - clicking a mark pops up this hunk's comparison with the last commit in place.
- **The "show only changed files" switch**: on the desktop the tree keeps only changed files and their parent directories. The phone pages through the session repository's changes, flattened by relative path.
- **Directories not in a git repository**: not marked.
- **Colors**: belong to design/; no color values are written here (see [foundations.md](../../design/foundations.md) "git marks", tentative). The constraint is: red only for errors, amber only for "pending", and neither is used for git marks; deletions use a gray strikethrough, additions green, modifications blue.

## 5. Not done

- **A "Changes" tab summarizing diffs**:
  - each edit in the conversation expands in place only on that tool line (UI details in design/).
  - to know which files changed in total, look at the files pane's git marks.
  - why: if the same change appeared in the edit line, the summary tab and the files pane, the content would be repeated and the UI noisy.
- **Writing review comments on the diff back to the agent**, and **staging, committing or reverting in the pane**:
  - these are code review and git operations, which the product does not do (see [product.md](../product.md#out-of-scope)).
  - if needed, do them in the terminal or hand them to the agent.
