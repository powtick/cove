# Files pane

This document defines the files pane: how both clients browse, preview and modify files on the session's device, how wide the scope is, which read and write operations exist on the node, and how changes are marked by git. Layout, colors and motion belong to [design/](../../design/README.md); how operations are authorized and registered is in [operations.md](operations.md).

## 1. How each client does it

Files are on the node, and clients connect only to the hub. Viewing and modifying files are operations on the node, forwarded by the hub and passing through the gateway like any other operation: authorization, audit.

- **Desktop**:
  - lives in the right-hand panel, sharing it with the plan reader;
  - the editor is CodeMirror 6. Clicking a file link in a reply opens it in the same panel positioned at the line. The composer's `@` uses `fs/search` to complete within the session directory, and does not follow the directory the files pane has navigated to.
  - the panel keeps its expanded state, file and unsaved content per domain and session. When navigating away or closing, it releases the watch, and on returning or reconnecting it resubscribes on the current connection. Leaving the domain clears it all.
- **Phone**:
  - native preview with syntax highlighting;
  - tapping "Edit" switches to the system text view (UITextView), and tapping "Done" saves.
- **What the file page shows**: rendered views drawn by the client itself from what `fs/read` and `fs/download` return: Markdown, CSV and TSV tables, a JSON tree, pictures, PDF (Chromium's viewer on desktop, PDFKit on the phone), source colored by language, and HTML and Mermaid drawn in a sandbox that can reach nothing. On desktop an HTML file is parsed inert, stripped of everything that runs, submits, navigates or loads (`files/html.ts`), and drawn in an `<iframe sandbox="">` whose `srcdoc` carries a policy that allows only inline styles and `data:` pictures; Mermaid runs in an `<iframe sandbox="allow-scripts">` with no network and tells the page only its height or its error (`files/views/Diagram.tsx`), and the main process lets no frame navigate (`will-frame-navigate`). Nothing is rendered on the node and no page is streamed; the rules are in [design/files.md §7](../../design/files.md#7-the-file-page).
- **Opening elsewhere**: Quick Look, “Open” and download take a copy through the same download path as attachments ([design/files.md §8](../../design/files.md#8-attachments-and-opening-elsewhere)); the copy is never written back. On desktop the main process does all three (`main/open-with.ts`, `main/ipc.ts`): it streams the download to disk with progress and a cancel (`hubSaveFile`, `hubOpenFile`, `hubFileCancel`), asks Launch Services through `osascript` (JavaScript for Automation, no helper app) about an empty file of the same extension for its kind, its icon, the default app and the others, and opens a copy saved in Downloads under a free name with `com.apple.quarantine` set, in the default app (`shell.openPath`) or in one Launch Services listed (`open -a`). Names that `mayOpen` refuses (programs, installers, scripts, links, no extension) are never handed over, and an HTML file asks first.
- **Why these choices**:
  - CodeMirror 6 is the mainstream choice in comparable desktop products, supports per-need packaging and is small. Monaco is large and unusable on phones.
  - the phone does not run an editor inside a web view. The system text view comes with the input method, selection and find-and-replace; comparable products that let users edit files on a phone also use system text controls.

On the import directory page, the hub fills in project ids for the current directory and each registered subdirectory. The node reports the verified real path for symlinks. Rows are sorted by directory name, a page is filled from after the cursor and one extra visible directory peeked at to decide whether there is a next page. Only rows to be returned on this page have Git marks looked up.

One browse shares the resolution of the home directory and protected paths. Each probed subdirectory still separately verifies its real path, device number and open directory handle. Parent directory identity and protected paths are re-checked before probing and before returning; on detecting a change, the whole page is discarded and `path_denied` returned. The next request resolves again.

The macOS directory chooser requests the relevant system file access only when the user actually enters a directory, and does not probe on behalf of Git marks in sibling protected directories. The listing likewise does not probe mount points across filesystems for Git marks. Protected directories and mount points can still appear in the listing for users to enter themselves; the path-denial rules are unchanged.

## 2. Scope: permissive, but not a security boundary

- **Can view**: the file tree only looks inside the session directory (the session's cwd or worktree); neither client navigates upward or lists parent directories (maintainer, 12-13). When a file link in a reply points outside the session directory, that one file can still be opened; the read/write scope on the node follows the items below and is not tightened because of it.
- **Can modify**: files inside the home directory can be modified; outside the home directory they are read-only.
- **Delete**: files deleted in the pane go to the trash, not deleted outright.
  - macOS moves them to the system trash;
  - Linux follows the freedesktop specification and uses `~/.local/share/Trash`.
- **Never openable**: the locations below cannot be listed, read or written, and always return `path_denied`.

  | What | macOS | Linux |
  |---|---|---|
  | SSH, cloud service and GPG keys | `~/.ssh`, `~/.aws`, `~/.gnupg` | Same |
  | Keychains | `~/Library/Keychains` | `~/.local/share/keyrings` |
  | Browser profiles | `~/Library/Safari`, and directories of Chrome, Firefox and other browsers under `~/Library/Application Support/` | `~/.config/google-chrome`, `~/.config/chromium`, `~/.mozilla` |
  | Cove credentials and data | `~/.cove/node` (node credential, temporary settings files at launch), the hub data directory (master key, recovery key, certificate key) | Same |
  | Agent login credentials | files where agents store logins, such as `~/.codex/auth.json` | Same, plus `~/.claude/.credentials.json` |

  - the list is a per-platform constant in node code; to add another browser or agent, only add to this constant.
  - the check first resolves the path to its real path (unwrapping symlinks too), then compares against the list and the home directory. So a link in a repository pointing at `~/.ssh` is equally unopenable.
- **This is not a security boundary**:
  - connecting to a session means the terminal, where any file can be read and written.
  - these restrictions only guard against slips: deleting a file by mistake, opening a private key on a phone, showing credentials on screen.

## 3. Read and write operations

The operations below are registered in the `ops/` table, with a `_cove/` prefix on the wire (such as `_cove/fs/read`). The hub authorizes first, then forwards to the session's node.

| Operation | What it does |
|---|---|
| `fs/list` | Lists a directory, paginated (cursor per page plus a per-page limit); each item carries name, type, size, modification time and git status |
| `fs/read` | Chunked read (offset plus length), returning this chunk's content, the total file size, the version, and whether it is text or binary |
| `fs/write` | Writes the whole file back with the version read; the version is empty when writing a new file |
| `fs/trash` | Moves the file to the trash |
| `fs/download` | Opens a one-time download address for binaries and large files (via the hub's HTTP, resumable) |
| `fs/watch`, `fs/unwatch` | Starts or stops watching an open directory or file |
| `fs/git_status` | Lists uncommitted changes in the repository (path plus A / M / D / U) |
| `fs/git_diff` | Which hunks of a file changed relative to HEAD; both the marks beside line numbers and the comparison shown on click come from here |

- **Paths**:
  - always absolute paths on the node.
  - every request the node receives re-resolves the real path and checks section 2's scope, not trusting client-side judgement.
- **Versions and conflicts**:
  - the version is the sha256 of the file content. Editable files are at most 1 MB, so hashing is cheap; comparing only modification times is unreliable.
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
- **Large files**: anything over 1 MB is view-only and read in chunks; forcing a write returns `file_too_large`. The phone positions at the line from a reply link, stops once found, and automatically reads up to 10 pages (including the first). Beyond that it keeps reading as the user scrolls.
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
