// The install script, run for real by `/bin/sh` with `curl`, `openssl`, `uname` and `cove` stubbed on `PATH`. Runs
// are detached (no controlling terminal) unless a test gives the script a pseudo-terminal to ask on.
import { beforeEach, describe, expect, onTestFinished, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { installScript } from "../../../src/hub/nodes/install.js";
import { parseNodeArgs } from "../../../src/node/cli.js";
import { generateEd25519KeyPair, sha256Hex, signEd25519 } from "../../../src/platform/crypto.js";
import {
  INSTALL_CONNECT_TIMEOUT_S,
  INSTALL_DOWNLOAD_ATTEMPTS,
  INSTALL_LOW_SPEED_BYTES_PER_SECOND,
  INSTALL_LOW_SPEED_TIME_S,
  MIN_HC_VERSION,
  RELEASE_DOWNLOAD_MS,
  SECOND_MS,
} from "../../../src/shared/constants.js";
import { parseReleaseUrlPath, releaseStorePath, releaseTarget, releaseUrlPath, sshReleaseMessage, sshReleaseSignature } from "../../../src/shared/release.js";

const FP = `${"A".repeat(43)}=`;
const TOKEN = "tok-123";
const input = { addrs: ["10.9.9.9:1", "192.168.1.5:47600"], fingerprint: FP, version: "0.1.0", releaseKey: undefined };
const signedInput = { ...input, releaseKey: "MCowBQYDK2VwAyEA".padEnd(59, "A") + "=" };
const first = "curl https://10.9.9.9:1/releases/0.1.0/macos-arm64/cove";
const second = "curl https://192.168.1.5:47600/releases/0.1.0/macos-arm64/cove";
let dir: string;

/** Writes an executable stub into the fake `PATH`. */
function stub(name: string, body: string): void {
  const path = join(dir, "bin", name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function env(extra: Record<string, string> = {}): Record<string, string> {
  return { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, HOME: join(dir, "home"), TMPDIR: dir, LOG: join(dir, "log"), SIG_EXIT: "0", ...extra };
}

/** As `curl … | sh` runs it, script on stdin; in a new session (`setsid`), so there is no terminal to ask on. */
async function sh(script: string, vars: Record<string, string>, args: string[] = []) {
  const proc = Bun.spawn(["/bin/sh", "-s", "--", ...args], { stdin: new TextEncoder().encode(script), stdout: "pipe", stderr: "pipe", env: vars, detached: true });
  try {
    // Let the runner service subprocess I/O instead of blocking a test on a detached spawnSync.
    const [status, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { status, stdout, stderr };
  } finally {
    if (proc.exitCode === null) proc.kill();
  }
}

/** With the token in `COVE_JOIN_TOKEN`. */
function run(script: string, extra: Record<string, string> = {}) {
  return sh(script, env({ COVE_JOIN_TOKEN: TOKEN, ...extra }));
}

function logLines(): string[] {
  return readFileSync(join(dir, "log"), "utf8").trim().split("\n");
}

function curlArgs(): string[] {
  return readFileSync(join(dir, "curl-args"), "utf8").trim().split("\n");
}

/** Simulate curl's HTTP status and TLS timing. A stall may happen before headers or during the body. */
function stubCurl(...replies: (number | "empty" | "waiting" | "stalled")[]) {
  // The "binary" is a script that logs how it was called, what came on its stdin with `--token-stdin`, and whether
  // the token was left in its environment.
  stub(
    "curl",
    [
      'echo "$*" >> "$TMPDIR/curl-args"',
      '[ -z "$COVE_JOIN_TOKEN" ] || exit 99',
      'out=""; url=""; while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; https://*) url="$1"; shift ;; *) shift ;; esac; done',
      'echo "curl $url" >> "$LOG"',
      // The hc installer is fetched to stdout (no -o); this stub has no file to serve it, so serve nothing.
      '[ -n "$out" ] || exit 0',
      'count=0; while IFS= read -r line; do count=$((count + 1)); done < "$TMPDIR/curl-args"',
      'case "$count" in',
      ...replies.map((reply, i) => `  ${i + 1}) reply=${reply} ;;`),
      "  *) reply=200 ;;",
      "esac",
      'case "$reply" in',
      "  200) printf 200:0.002000 ;;",
      "  empty) printf 200:0.002000; exit 0 ;;",
      "  28) printf 000:0.000000; exit 28 ;;",
      "  waiting) printf 000:0.002000; exit 28 ;;",
      '  stalled) printf 200:0.002000; echo partial > "$out"; exit 28 ;;',
      '  ???) printf "%s:0.002000" "$reply"; exit 22 ;;',
      '  *) echo partial > "$out"; exit "$reply" ;;',
      "esac",
      "{",
      "printf '%s\\n' '#!/bin/sh' 'echo \"cove $*\" >> \"$LOG\"'",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, expanded when the fake runs
      'printf \'%s\\n\' \'case " $* " in *" --token-stdin "*) IFS= read -r t; echo "stdin $t env ${COVE_JOIN_TOKEN:-unset}" >> "$LOG" ;; esac\'',
      'echo "# from $url"',
      '} > "$out"',
    ].join("\n"),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cove-install-"));
  const root = dir;
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "home"));
  stub("uname", 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; esac');
  // The first address does not answer; the second serves the binary and its signature.
  stubCurl(7, 7, 7);
  stub("openssl", 'echo "openssl $1" >> "$LOG"; case "$1" in pkey) exit 0 ;; pkeyutl) exit "$SIG_EXIT" ;; esac');
  // A current hc is already installed; the install script's terminal host check passes silently.
  stub("hc", `case "$1" in --version) echo "hc ${MIN_HC_VERSION}" ;; esac`);
});

describe("release paths", () => {
  test("only the Mac arm64 target serves the update zip and its OpenSSH signature", () => {
    for (const file of ["Cove.zip", "Cove.zip.sshsig"] as const) {
      expect(parseReleaseUrlPath(`/releases/1.2.3/macos-arm64/${file}`)).toEqual({ version: "1.2.3", target: "macos-arm64", file });
      for (const path of ["1.2.3/macos-x64", "1.2.3/linux-arm64", "../macos-arm64", "1.2.3/macos-arm64/.."]) expect(parseReleaseUrlPath(`/releases/${path}/${file}`)).toBeUndefined();
    }
    expect(parseReleaseUrlPath("/releases/1.2.3/macos-arm64/Cove.zip.sig")).toBeUndefined();
  });

  test("a release binary accepts both signature formats", () => {
    expect(releaseTarget("macos", "arm64")).toBe("macos-arm64");
    expect(releaseTarget("windows", "x64")).toBe("windows-x64");
    expect(releaseTarget("windows", "arm64")).toBeUndefined();
    expect(parseReleaseUrlPath("/releases/0.1.0/windows-x64/cove")).toEqual({ version: "0.1.0", target: "windows-x64", file: "cove" });
    const file = { version: "0.1.0", target: "linux-x64", file: "cove.sig" } as const;
    expect(parseReleaseUrlPath(releaseUrlPath(file))).toEqual(file);
    expect(parseReleaseUrlPath("/releases/0.1.0/linux-x64/cove.sshsig")).toEqual({ ...file, file: "cove.sshsig" });
    expect(releaseStorePath(file)).toBe("0.1.0/linux-x64/cove.sig");
    for (const bad of ["/releases/../linux-x64/cove", "/releases/0.1.0/linux-x64/other", "/releases/0.1.0/win-x64/cove", "/releases/0.1.0/linux-x64/cove/x", "releases/0.1.0/linux-x64/cove"]) {
      expect(parseReleaseUrlPath(bad)).toBeUndefined();
    }
  });
});

describe("installScript", () => {
  test("refuses values that could break out of the script", () => {
    expect(() => installScript({ ...input, addrs: ["h:1; rm -rf ~"] })).toThrow();
    expect(() => installScript({ ...input, addrs: [] })).toThrow();
    expect(() => installScript({ ...input, fingerprint: "x'y" })).toThrow();
    expect(() => installScript({ ...input, version: "0.1.0$(id)" })).toThrow();
    expect(() => installScript({ ...input, releaseKey: "abc'" })).toThrow();
  });

  test("downloads from the first hub address that answers, installs, joins with the token on stdin, registers the service", async () => {
    const script = installScript(input);
    expect(script).not.toContain(TOKEN);
    writeFileSync(join(dir, "log"), "");
    const result = await run(script);
    expect(result.status, result.stderr).toBe(0);
    expect(logLines()).toEqual([first, first, first, second, `cove node join --token-stdin --hub 192.168.1.5:47600 --fp ${FP}`, `stdin ${TOKEN} env unset`, "cove node service install"]);
    expect(parseNodeArgs(["service", "install"], { homeDir: join(dir, "home"), nodeDir: join(dir, "node") })).toMatchObject({ ok: true, command: { action: "service" } });
    const invoked = logLines().find((line) => line.startsWith("cove node join "));
    if (invoked === undefined) throw new Error("installer did not invoke node join");
    expect(parseNodeArgs(invoked.split(" ").slice(2), { homeDir: join(dir, "home"), nodeDir: join(dir, "node") })).toMatchObject({
      ok: true,
      command: { action: "join", tokenSource: { kind: "stdin" }, hubAddr: "192.168.1.5:47600", fingerprint: FP },
    });
    expect(readFileSync(join(dir, "home", ".cove", "bin", "cove"), "utf8")).toContain("# from https://192.168.1.5:47600/");
  });

  test("retries curl 52 and an empty 200 at the same pinned address without reusing a partial file", async () => {
    stubCurl(52, "empty", 200);
    const result = await run(installScript(signedInput));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("empty reply");
    expect(result.stderr).toContain(`10.9.9.9:1 (attempt ${INSTALL_DOWNLOAD_ATTEMPTS}/${INSTALL_DOWNLOAD_ATTEMPTS})`);
    expect(logLines().filter((s) => s.startsWith("curl "))).toEqual([first, first, first, `${first}.sig`]);
    for (const args of curlArgs()) {
      expect(args).toContain(`--connect-timeout ${INSTALL_CONNECT_TIMEOUT_S} `);
      expect(args).toContain(`--speed-limit ${INSTALL_LOW_SPEED_BYTES_PER_SECOND} `);
      expect(args).toContain(`--speed-time ${INSTALL_LOW_SPEED_TIME_S} `);
      expect(args).not.toContain("--max-time");
      expect(args).toContain(`--pinnedpubkey sha256//${FP} `);
      expect(args).toContain("-w %{http_code}:%{time_appconnect}");
      expect(args).not.toContain(TOKEN);
    }
  });

  test("skips retries on 404, prefers the working host for signatures and follows a successful fallback for join", async () => {
    stubCurl(404, 200, 503, 429, 507, 200);
    const result = await run(installScript(signedInput));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("HTTP 404");
    expect(result.stderr).toContain("HTTP 503");
    const sig = `${second}.sig`;
    expect(logLines().filter((s) => s.startsWith("curl "))).toEqual([first, second, sig, sig, sig, `${first}.sig`]);
    expect(logLines()).toContain(`cove node join --token-stdin --hub 10.9.9.9:1 --fp ${FP}`);
  });

  test("a connect timeout advances immediately, while a stalled body and HTTP 408 retry at the connected address", async () => {
    stubCurl(28, "stalled", 408, 200);
    const result = await run(installScript(input));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("10.9.9.9:1: connection timed out");
    expect(result.stderr).toContain("192.168.1.5:47600: transfer stalled");
    expect(logLines().filter((s) => s.startsWith("curl "))).toEqual([first, second, second, second]);
    for (const args of curlArgs()) expect(args).toContain(`--speed-time ${INSTALL_LOW_SPEED_TIME_S} `);
  });

  test("a stall after TLS but before headers allows one full upstream wait on the same address", async () => {
    stubCurl("waiting", "waiting", 200);
    const result = await run(installScript(input));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("waiting for the hub to send release headers");
    expect(logLines().filter((s) => s.startsWith("curl "))).toEqual([first, first, first]);
    const args = curlArgs();
    expect(args[0]).toContain(`--speed-time ${INSTALL_LOW_SPEED_TIME_S} `);
    expect(args[1]).toContain(`--speed-time ${RELEASE_DOWNLOAD_MS / SECOND_MS} `);
    expect(args[2]).toContain(`--speed-time ${INSTALL_LOW_SPEED_TIME_S} `);
  });

  test("exhausted downloads give advice without installing or joining, so the code can be used on a later run", async () => {
    stubCurl(28, 28);
    const script = installScript(signedInput);
    const failed = await run(script);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("connection timed out");
    expect(failed.stderr).toContain("from any hub address");
    expect(failed.stderr).toContain("Check the LAN or VPN");
    expect(failed.stderr).not.toContain(TOKEN);
    expect(logLines()).toEqual([first, second]);
    expect(existsSync(join(dir, "home", ".cove", "bin", "cove"))).toBe(false);
    const retried = await run(script);
    expect(retried.status, retried.stderr).toBe(0);
    expect(logLines().filter((s) => s.startsWith("stdin "))).toEqual([`stdin ${TOKEN} env unset`]);
  });

  test("a pin mismatch on every address while fetching a signature stops before join without retrying the wrong hub", async () => {
    stubCurl(200, 90, 90);
    const failed = await run(installScript(signedInput));
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("public key check");
    expect(failed.stderr).toContain("could not download cove.sig");
    expect(logLines()).toEqual([first, `${first}.sig`, `${second}.sig`]);
    expect(existsSync(join(dir, "home", ".cove", "bin", "cove"))).toBe(false);
  });

  test("without COVE_JOIN_TOKEN it asks on the terminal, and what is typed is not echoed", async () => {
    const file = join(dir, "install.sh");
    writeFileSync(file, installScript(input));
    writeFileSync(join(dir, "log"), "");
    const decoder = new TextDecoder();
    let screen = "";
    const { promise: asked, resolve } = Promise.withResolvers<void>();
    const proc = Bun.spawn(["/bin/sh", file], {
      env: env(),
      terminal: {
        data(_terminal, data) {
          screen += decoder.decode(data, { stream: true });
          if (screen.includes("join code: ")) resolve();
        },
      },
    });
    try {
      await Promise.race([
        asked,
        proc.exited.then((code) => {
          throw new Error(`installer ended before its prompt (${code}): ${screen}`);
        }),
      ]);
      proc.terminal?.write(`${TOKEN}\n`);
      expect(await proc.exited).toBe(0);
      expect(screen).not.toContain(TOKEN);
      expect(curlArgs()[0]).toContain("--progress-bar");
      expect(logLines()).toContain(`stdin ${TOKEN} env unset`);
    } finally {
      proc.kill();
      proc.terminal?.close();
    }
  });

  test("verifies the signature before installing a signed release", async () => {
    writeFileSync(join(dir, "log"), "");
    const result = await run(installScript(signedInput));
    expect(result.status, result.stderr).toBe(0);
    expect(logLines()).toContain("openssl pkeyutl");
    expect(existsSync(join(dir, "home", ".cove", "bin", "cove"))).toBe(true);
  });

  test("stock macOS checks the downloaded executable with ssh-keygen before running it", async () => {
    const key = generateEd25519KeyPair();
    const spki = key.publicKeyPem.replace(/-----[^-]+-----|\s/g, "");
    const script = installScript({ ...input, releaseKey: spki });
    const bytes = Buffer.from("#!/bin/sh\nexit 0\n");
    const message = sshReleaseMessage(Buffer.from(sha256Hex(bytes), "hex"));
    writeFileSync(join(dir, "cove"), bytes);
    writeFileSync(join(dir, "cove.sig"), signEd25519(bytes, key.privateKeyPem));
    writeFileSync(join(dir, "cove.sshsig"), sshReleaseSignature(spki, signEd25519(message, key.privateKeyPem)));
    stub("openssl", "exit 1");
    stub("curl", 'while [ "$1" != -o ]; do shift; done; cp "$TMPDIR/$(basename "$3")" "$2" && printf 200:0.002000');
    const bin = join(dir, "home", ".cove", "bin", "cove");
    const ok = await run(script);
    expect(ok.status, ok.stderr).toBe(0);
    rmSync(bin);
    writeFileSync(join(dir, "cove"), "#!/bin/sh\nexit 1\n");
    const bad = await run(script);
    expect(bad.stderr).toContain("OpenSSH release signature does not match");
    expect(bad.status).toBe(1);
    expect(existsSync(bin)).toBe(false);
  });

  test("a bad signature installs nothing", async () => {
    writeFileSync(join(dir, "log"), "");
    const bad = await run(installScript(signedInput), { SIG_EXIT: "1" });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("signature does not match");
    expect(readFileSync(join(dir, "log"), "utf8")).toContain("cove.sig");
    expect(existsSync(join(dir, "home", ".cove", "bin", "cove"))).toBe(false);
  });

  test("installs hc when missing and says sessions will not start without it", async () => {
    const missingBin = join(dir, "bin-no-hc");
    mkdirSync(missingBin);
    for (const name of ["uname", "openssl", "curl"]) copyFileSync(join(dir, "bin", name), join(missingBin, name));
    const script = installScript(input);
    writeFileSync(join(dir, "log"), "");
    const result = await run(script, { PATH: `${missingBin}:/usr/bin:/bin` });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("releases.herdr.dev/core/install.sh");
    expect(result.stderr).toContain(`starts no sessions until hc ${MIN_HC_VERSION} or newer`);
    expect(logLines()).toContain("curl https://releases.herdr.dev/core/install.sh");
    expect(logLines()).toContain(`stdin ${TOKEN} env unset`);
  });

  test("an older hc is reported, with the version Cove needs, and not updated without a terminal", async () => {
    const oldBin = join(dir, "bin-old-hc");
    mkdirSync(oldBin);
    for (const name of ["uname", "openssl", "curl"]) copyFileSync(join(dir, "bin", name), join(oldBin, name));
    writeFileSync(join(oldBin, "hc"), '#!/bin/sh\ncase "$1" in --version) echo "hc 0.1.0" ;; update) echo "hc update" >> "$LOG" ;; esac\n', { mode: 0o755 });
    writeFileSync(join(dir, "log"), "");
    const result = await run(installScript(input), { PATH: `${oldBin}:/usr/bin:/bin` });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain(`hc 0.1.0 is older than ${MIN_HC_VERSION}`);
    expect(result.stderr).toContain("not updating hc");
    expect(logLines()).not.toContain("hc update");
  });

  test("with no token and no terminal to ask on it says how to run it", async () => {
    const result = await sh(installScript(input), env({ PATH: "/usr/bin:/bin" }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("usage");
  });

  test("refuses a legacy positional code without printing it", async () => {
    const result = await sh(installScript(input), env(), [TOKEN]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("argument");
    expect(result.stderr).not.toContain(TOKEN);
  });
});
