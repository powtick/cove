import { execFile } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import * as z from "zod";
import { mayOpen } from "../../../design/fixtures/file-kinds.js";
import type { AppChoice, FileApps } from "../shared/bridge";

/*
 * Opening a file in another app on this Mac (design/files.md §8). Which apps take a file, their names and icons come
 * from Launch Services, asked through `osascript` about an empty file with the same extension; nothing is hard-coded
 * and nothing leaves this process but to the window. Opening saves a copy in Downloads under a safe name that no file
 * there has yet (the copy is the user's from then on: never overwritten, never cleaned up), marks it as downloaded and
 * hands it to the default app or to one Launch Services listed; programs, installers and scripts are never handed
 * over (`mayOpen`, on the name as given and as saved).
 */

/** Asks Launch Services about one file: its kind, its icon, the default app and every app that takes it (JXA). */
const ASK = `ObjC.import("AppKit");
function png(image, side) {
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, side, side, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
  image.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, side, side), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
  $.NSGraphicsContext.restoreGraphicsState;
  return ObjC.unwrap(rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $()).base64EncodedStringWithOptions(0));
}
function run(argv) {
  const ws = $.NSWorkspace.sharedWorkspace;
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const fallback = ws.URLForApplicationToOpenURL(url);
  const all = ws.URLsForApplicationsToOpenURL(url);
  const paths = fallback.isNil() ? [] : [ObjC.unwrap(fallback.path)];
  for (let i = 0; i < all.count; i++) paths.push(ObjC.unwrap(all.objectAtIndex(i).path));
  const apps = [];
  for (const app of [...new Set(paths)].slice(0, 32))
    apps.push({ path: app, name: ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(app)), icon: png(ws.iconForFile(app), 64) });
  const type = ws.typeOfFileError(argv[0], null);
  return JSON.stringify({
    kind: type.isNil() ? null : ObjC.unwrap(ws.localizedDescriptionForType(type)) || null,
    icon: png(ws.iconForFile(argv[0]), 128),
    default: fallback.isNil() ? null : ObjC.unwrap(fallback.path),
    apps,
  });
}`;

const AnswerSchema = z.object({
  kind: z.string().max(300).nullable(),
  icon: z.string().max(1_000_000),
  default: z.string().max(4096).nullable(),
  apps: z.array(z.object({ path: z.string().min(1).max(4096), name: z.string().min(1).max(300), icon: z.string().max(400_000) })).max(32),
});

/** What opening needs from macOS; the checks give a fake one. */
export interface System {
  /** The JSON Launch Services gave about `path` (`ASK`). */
  ask(path: string): Promise<string>;
  /** Opens `path` in `app` (its bundle path) or, null, the default app. */
  open(path: string, app: string | null): Promise<void>;
  /** Marks the file as downloaded, so the system treats it as such. */
  quarantine(path: string): Promise<void>;
}

/** A name that is safe to write in a folder of ours: one component, no control characters, its extension kept. */
export function safeName(name: string): string {
  const clean = Array.from(name.normalize("NFC"))
    .filter((ch) => ch >= " " && ch !== "\u007f")
    .join("")
    .replace(/[/\\:]/g, "_")
    .replace(/^[.\s]+/, "")
    .trim();
  if (!clean) return "file";
  // Cut by characters, not UTF-16 units, so an emoji or a CJK supplement is never split.
  const chars = Array.from(clean);
  const ext = Array.from(extname(clean));
  const max = 120;
  return chars.length <= max ? clean : chars.slice(0, max - ext.length).join("") + ext.join("");
}

const dataUrl = (base64: string) => (base64 ? `data:image/png;base64,${base64}` : null);

/** `name`, or `name 2`, `name 3`, … before its extension: the first that `taken` says is free. */
export async function freeName(name: string, taken: (name: string) => Promise<boolean>): Promise<string> {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? name : `${stem} ${n}${ext}`;
    if (!(await taken(candidate))) return candidate;
  }
  throw new Error("no free name");
}

/** A file that already exists at `path` (whatever it is). */
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** Writes the copy at `path`, failing rather than replacing a file that took that name meanwhile. */
type WriteCopy = (path: string) => Promise<void>;

/** Apps for each extension, asked once until the window comes back to the front (the user may have changed a default). */
export class OpenWith {
  readonly #system: System;
  readonly #downloads: () => string;
  readonly #scratch: string;
  readonly #asked = new Map<string, Promise<FileApps | null>>();

  /** `downloads`: where opened copies are kept; `scratch`: where the empty probe files for Launch Services go. */
  constructor(system: System, downloads: () => string, scratch: string = tmpdir()) {
    this.#system = system;
    this.#downloads = downloads;
    this.#scratch = scratch;
  }

  /** The apps that take a file named `name`; null when Launch Services couldn't say. */
  apps(name: string): Promise<FileApps | null> {
    const ext = extname(safeName(name)).toLowerCase();
    const key = /^\.[\p{L}\p{N}_-]{1,32}$/u.test(ext) ? ext : "";
    let asked = this.#asked.get(key);
    if (!asked) {
      asked = this.#ask(`probe${key}`).catch(() => null);
      this.#asked.set(key, asked);
    }
    return asked;
  }

  forget(): void {
    this.#asked.clear();
  }

  /**
   * Saves a copy in Downloads with `write`, marks it downloaded and opens it in `app` (one the system listed for it)
   * or the default app. False: the file is not one to hand to another app, `app` is not one of its apps, or the copy
   * is no longer `wanted` once it has arrived. A copy that couldn't be opened stays where it was saved.
   */
  async open(name: string, app: string | null, write: WriteCopy, wanted: () => boolean = () => true): Promise<string | false> {
    const safe = safeName(name);
    if (!mayOpen(name) || !mayOpen(safe)) return false;
    if (app !== null) {
      const apps = await this.apps(name);
      if (!apps || ![apps.default, ...apps.others].some((a) => a?.path === app)) return false;
    }
    const path = await this.#save(safe, write);
    await this.#system.quarantine(path);
    // Stopped after the copy arrived: it stays saved, but nothing opens.
    if (!wanted()) return false;
    await this.#system.open(path, app);
    return path;
  }

  async #save(name: string, write: WriteCopy): Promise<string> {
    const folder = this.#downloads();
    const path = join(folder, await freeName(name, (candidate) => exists(join(folder, candidate))));
    await write(path);
    return path;
  }

  async #ask(probe: string): Promise<FileApps | null> {
    const dir = await mkdtemp(join(this.#scratch, "cove-probe-"));
    try {
      const path = join(dir, probe);
      await writeFile(path, "", { mode: 0o600, flag: "wx" });
      const answer = AnswerSchema.parse(JSON.parse(await this.#system.ask(path)));
      const apps = answer.apps.map((a): AppChoice => ({ path: a.path, name: a.name, icon: dataUrl(a.icon) }));
      const fallback = apps.find((a) => a.path === answer.default) ?? null;
      // One row per name: a second copy of an app (another folder, an old version) reads the same in a menu.
      const names = new Set(fallback ? [fallback.name] : []);
      const others = apps.filter((a) => !names.has(a.name) && names.add(a.name));
      return { kind: answer.kind, icon: dataUrl(answer.icon), default: fallback, others };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

const run = (file: string, args: string[]) =>
  new Promise<string>((resolve, reject) => execFile(file, args, { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout))));

/** macOS itself: `osascript` for Launch Services, `xattr` for the download mark, `open` for the app. */
export function macSystem(openDefault: (path: string) => Promise<string>, clock: () => number): System {
  return {
    ask: (path) => run("/usr/bin/osascript", ["-l", "JavaScript", "-e", ASK, path]),
    async open(path, app) {
      if (app === null) {
        const failed = await openDefault(path);
        if (failed) throw new Error(failed);
        return;
      }
      await run("/usr/bin/open", ["-a", app, "--", path]);
    },
    async quarantine(path) {
      await run("/usr/bin/xattr", ["-w", "com.apple.quarantine", `0081;${Math.floor(clock() / 1000).toString(16)};Cove;`, path]);
    },
  };
}
