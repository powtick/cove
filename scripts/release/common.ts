import { spawnSync } from "node:child_process";
import { createPrivateKey, type KeyObject } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { AppleBundleIdSchema, AppleTeamIdSchema } from "@cove/backend/ops";

export const NOTICES = "THIRD_PARTY_NOTICES.md";
export const APP_NAME = "Cove";
export const MIN_MACOS = "26.0";
export const root = join(import.meta.dir, "../..");
export const icon = join(root, "apple/App/Assets.xcassets/AppIcon.appiconset/AppIcon.png");

interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  // "tee" also prints the captured output, including when the tool fails.
  capture?: boolean | "tee";
}

export async function entrypoint(fallback: string, body: (args: string[]) => void | Promise<void>): Promise<void> {
  try {
    await body(Bun.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : fallback);
    process.exitCode = 1;
  }
}

export function run(command: string, args: string[], { cwd = root, capture = false, env = Bun.env }: RunOptions = {}): string {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", stdio: ["ignore", capture ? "pipe" : "inherit", "inherit"] });
  if (capture === "tee" && result.stdout) process.stdout.write(result.stdout);
  if (result.error || result.status !== 0) {
    const error: NodeJS.ErrnoException | undefined = result.error;
    throw new Error(`${command} failed (${error?.code ?? error?.message ?? result.status ?? result.signal})`);
  }
  return result.stdout?.trim() ?? "";
}

export function writePlist(path: string, data: object): void {
  const result = spawnSync("plutil", ["-convert", "xml1", "-o", path, "-"], { input: JSON.stringify(data), stdio: ["pipe", "ignore", "inherit"] });
  if (result.status !== 0) throw new Error(`Cannot create ${path}`);
}

export interface ApiKey {
  path: string;
  id: string;
  issuer: string;
  privateKey: KeyObject;
}

const example = "scripts/release/release.xcconfig.example";
const settings = ["DEVELOPMENT_TEAM", "COVE_BUNDLE_ID_PREFIX", "COVE_DEVELOPER_ID", "COVE_NOTARY_PROFILE", "COVE_ASC_ISSUER_ID", "COVE_ASC_KEY_PATH", "COVE_ASC_KEY_ID", "COVE_ASC_GROUP_ID"] as const;
export type Settings = Partial<Record<(typeof settings)[number], string>>;

// The parser supports literal KEY = value assignments and // comments.
export function parseConfig(text: string, env: NodeJS.ProcessEnv): Settings {
  const result: Settings = {};
  for (const line of text.split(/\r?\n/)) {
    const assignment = line.split("//", 1)[0]?.trim();
    if (!assignment) continue;
    const equal = assignment.indexOf("=");
    const key = assignment.slice(0, equal).trim() as keyof Settings;
    if (equal < 1 || !settings.includes(key)) continue;
    result[key] = assignment.slice(equal + 1).trim();
  }
  for (const key of settings) {
    if (env[key]?.trim()) result[key] = env[key].trim();
  }
  return result;
}

function fromHome(path: string, home: string): string {
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

export function releaseConfigPath(env: NodeJS.ProcessEnv = Bun.env): string {
  const home = env.HOME || homedir();
  const override = env.COVE_RELEASE_CONFIG;
  if (override) return resolve(fromHome(override, home));
  return join(releaseConfigDir(env), "release.xcconfig");
}

export function releaseConfigDir(env: NodeJS.ProcessEnv): string {
  const xdg = env.XDG_CONFIG_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(env.HOME || homedir(), ".config"), "cove");
}

/** Resolve the key or, before creating a new key, its parent directory. */
export function assertOutsideRepository(path: string): string {
  const realPath = realpathSync(path);
  const repository = realpathSync(root);
  if (realPath === repository || realPath.startsWith(repository + sep)) throw new Error("Keep the release key outside the repository.");
  return realPath;
}

export function loadConfig(env: NodeJS.ProcessEnv = Bun.env): Settings {
  if (env.GITHUB_ACTIONS === "true") return parseConfig("", env);
  const path = releaseConfigPath(env);
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    // A missing default is fine for local builds. Never silently ignore an explicit selection.
    if (env.COVE_RELEASE_CONFIG || !(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw new Error(`Cannot read release configuration at ${path} (see ${example}).`);
    }
  }
  return parseConfig(text, env);
}

const configLocation = Bun.env.GITHUB_ACTIONS === "true" ? "the GitHub Actions release environment" : `${releaseConfigPath()} (see ${example})`;

export function identifiers(config: Settings, signing: boolean) {
  const team = config.DEVELOPMENT_TEAM;
  if ((signing || team) && !AppleTeamIdSchema.safeParse(team).success) throw new Error(`Set the 10-character DEVELOPMENT_TEAM in ${configLocation}.`);
  const prefix = config.COVE_BUNDLE_ID_PREFIX;
  if (!prefix && (signing || team)) throw new Error(`Set COVE_BUNDLE_ID_PREFIX in ${configLocation} when DEVELOPMENT_TEAM is set.`);
  if (prefix && !AppleBundleIdSchema.safeParse(prefix).success) throw new Error(`Expected a reverse DNS COVE_BUNDLE_ID_PREFIX in ${configLocation}, e.g. org.example.`);
  const ios = `${prefix || "local"}.cove`;
  return { ios, desktop: `${ios}.desktop`, cli: `${ios}.cli` };
}

const KEY_ID = /^[A-Z0-9]{10,}$/;
export const issuerHelp = `Set COVE_ASC_ISSUER_ID in ${configLocation} for a team API key.`;

export function apiKey(config: Settings, home = homedir()): ApiKey | undefined {
  const directory = join(home, ".appstoreconnect");
  const { COVE_ASC_ISSUER_ID: issuer, COVE_ASC_KEY_PATH: override, COVE_ASC_KEY_ID: specified } = config;
  if (!issuer && !override && !specified) return;
  if (!issuer) throw new Error(issuerHelp);
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(issuer)) throw new Error(`Expected a team Issuer ID (UUID). ${issuerHelp}`);
  const keys = join(directory, "private_keys");
  let file = override && fromHome(override, home);
  if (!file && specified && KEY_ID.test(specified)) file = join(keys, `AuthKey_${specified}.p8`);
  if (!file) {
    const names = existsSync(keys) ? readdirSync(keys).filter((name) => name.endsWith(".p8")) : [];
    if (names.length !== 1 || !names[0]) throw new Error("Keep one AuthKey_<KeyID>.p8 in ~/.appstoreconnect/private_keys/ or set COVE_ASC_KEY_PATH.");
    file = join(keys, names[0]);
  }
  const fromName = /^AuthKey_([A-Z0-9]+)\.p8$/.exec(basename(file))?.[1];
  const id = specified || fromName;
  if (!id || !KEY_ID.test(id) || (fromName && fromName !== id)) throw new Error("Set COVE_ASC_KEY_ID to match AuthKey_<KeyID>.p8.");
  // Never include the supplied values or key parser errors in diagnostics.
  try {
    const path = assertOutsideRepository(file);
    if (!path.endsWith(".p8")) throw new Error();
    const privateKey = createPrivateKey(readFileSync(path));
    if (privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error();
    return { path, id, issuer, privateKey };
  } catch {
    throw new Error("COVE_ASC_KEY_PATH must point to a readable Apple P-256 .p8 outside the repository.");
  }
}

// GitHub masks configured secrets. Register generated passwords, tokens and
// temporary API key paths before a workflow step or tool can log them.
export function maskCredential(value: string): void {
  if (Bun.env.GITHUB_ACTIONS === "true") console.log(`::add-mask::${value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`);
}
