// Run the packaged installer with signed fixtures and no network, Docker daemon or system services.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_REPOSITORY } from "@cove/backend/release";
import { releaseAttachments, releaseSigner } from "./backend.js";

const secret = "private-read-only-token";
const version = "2.1.0";

const hub = `
case " $* " in
  *" hub status --json "*)
    done=false
    if [ -s setup.txt ]; then done=true; fi
    printf '{"setup_done":%s,"release":{"checking":false},"fingerprint":"fp","local_addr":"localhost"}\\n' "$done" ;;
  *" hub release-token "*)
    IFS= read -r token
    [ "$token" = "${secret}" ] || exit 11
    echo saved >>"$LOG" ;;
  *" hub setup "*)
    [ -z "$SETUP_REFUSED" ] || { echo "$SETUP_REFUSED" >&2; exit 2; }
    echo "keep-private" ;;
  *) exit 12 ;;
esac
`;

const docker = `
case " $* " in
  *" compose version "*|*" compose -f compose.yaml up "*) ;;
  *" config --format json "*)
    image=$(awk '/image: ghcr/ {print $2}' compose.yaml)
    if grep -q '^volumes:' compose.yaml; then
      printf '{"services":{"hub":{"image":"%s"}},"volumes":{"data":{"name":"demo_data"},"postgres":{"name":"demo_postgres"}}}\\n' "$image"
    else
      printf '{"services":{"hub":{"image":"%s"}}}\\n' "$image"
    fi ;;
  *" volume inspect "*) [ "$3" != "$MISSING_VOLUME" ] ;;
  *" run --rm --no-deps -T --entrypoint sh hub -ec "*)
    mkdir -p mock-volume
    script=$(printf '%s' "\${12}" | sed 's|/data/|mock-volume/|g')
    sh -ec "$script" ;;
  *" image inspect "*) [ -z "$MISSING_IMAGE" ] ;;
  *" pull "*) [ -z "$PULL_FAIL" ] ;;
  *" build "*)
    cmp runtime/Dockerfile.hub "$ASSETS/Dockerfile.hub"
    cmp runtime/THIRD_PARTY_NOTICES.md "$ASSETS/THIRD_PARTY_NOTICES.md"
    case " $* " in
      *" linux/amd64 "*) cmp runtime/cove-amd64 "$ASSETS/cove-linux-x64" ;;
      *" linux/arm64 "*) cmp runtime/cove-arm64 "$ASSETS/cove-linux-arm64" ;;
      *) exit 13 ;;
    esac ;;
  *" exec "*) ${hub} ;;
  *) exit 14 ;;
esac
`;

const curl = `
header=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output) out=$2; shift ;;
    --header) [ "$2" = @- ]; header=$(cat); shift ;;
    https://*) url=$1 ;;
  esac
  shift
done
case "$url" in
  https://download.example/*)
    [ -z "$header" ]
    cp "$ASSETS/$(basename "$url")" "$out"
    exit 0 ;;
esac
if [ -n "$PRIVATE" ]; then
  [ "$header" = "Authorization: Bearer ${secret}" ]
else
  [ -z "$header" ]
fi
case "$url" in
  */latest|*/tags/v*) cp "$LIST" "$out" ;;
  */assets/*)
    name=$(jq -er --argjson id "$(basename "$url")" '.assets[] | select(.id == $id) | .name' "$LIST")
    printf 'https://download.example/%s' "$name" ;;
  *) exit 15 ;;
esac
`;

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "cove-hub-install-"));
  const assets = join(dir, "assets");
  const destination = join(dir, "installed");
  const bin = join(dir, "bin");
  const list = join(dir, "release.json");
  const log = join(dir, "log");
  mkdirSync(bin);
  const stub = (name: string, body: string) => {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh
set -e
[ -z "$COVE_GITHUB_TOKEN" ]
echo "${name} $*" >>"$LOG"
${body}
`,
      { mode: 0o755 },
    );
  };
  stub("curl", curl);
  stub("docker", docker);
  stub("uname", 'if [ "$1" = -s ]; then echo Linux; else echo "$ARCH"; fi');
  stub("sleep", "exit 1");
  stub("loginctl", ":");
  stub("systemctl", ":");
  releaseAttachments(assets, version, releaseSigner({ HOME: dir }), (target, path) => {
    writeFileSync(path, "#!/bin/sh\n# " + target + '\nset -e\necho "cove $*" >>"$LOG"\n' + hub);
  });
  writeFileSync(list, JSON.stringify({ tag_name: "v" + version, assets: readdirSync(assets).map((name, i) => ({ id: i + 1, name })) }));
  const run = (vars: Record<string, string> = {}, args: string[] = [], input = "") => {
    writeFileSync(log, "");
    const proc = Bun.spawnSync(["/bin/bash", join(assets, "install-hub.sh"), "--domain", "Lab", "--dir", destination, ...args], {
      cwd: dir,
      env: { HOME: dir, PATH: bin + ":/usr/bin:/bin", LIST: list, LOG: log, ARCH: "aarch64", ASSETS: assets, ...vars },
      stdin: Buffer.from(input),
    });
    const calls = readFileSync(log, "utf8");
    const output = proc.stdout.toString() + proc.stderr.toString();
    expect(calls + output).not.toContain(secret);
    expect(output).not.toContain("keep-private");
    return { code: proc.exitCode, calls, output };
  };
  return { assets, destination, run, stub, file: (path: string) => readFileSync(join(destination, path), "utf8"), [Symbol.dispose]: () => rmSync(dir, { recursive: true, force: true }) };
}

test("anonymous Docker setup pulls the owner's release image without downloading another binary or saving a token", () => {
  using f = fixture();
  const image = "ghcr.io/" + RELEASE_REPOSITORY.split("/")[0]?.toLowerCase() + "/cove-hub:" + version;
  const first = f.run();
  expect(first.code, first.output).toBe(0);
  expect(first.calls).toContain("docker pull --platform linux/arm64 " + image);
  expect(first.calls).not.toMatch(/docker build|release-token|download\.example\/cove-/);
  const compose = f.file("compose.yaml");
  expect(compose).toContain("image: " + image);
  expect(compose).toContain("- data:/data");
  expect(compose.split("\n  hub:")[1]).toContain("\n    tmpfs:\n      - /var/lib/postgresql");
  expect(compose).toContain("- postgres:/var/lib/postgresql");
  expect(compose).toContain("\nvolumes:\n  data: {}\n  postgres: {}");
  expect(() => f.file("data/config.json")).toThrow();
  expect(f.file("setup.txt")).toBe("keep-private\n");
  const repeat = f.run();
  expect(repeat.code, repeat.output).toBe(0);
  expect(repeat.calls).not.toMatch(/docker (pull|build)|hub setup|curl /);
  const rebuilt = f.run({ MISSING_IMAGE: "1", PULL_FAIL: "1" });
  expect(rebuilt.code, rebuilt.output).toBe(0);
  expect(rebuilt.calls).toContain("/tags/v" + version);
  expect(rebuilt.calls).toContain("docker build --platform linux/arm64 --tag " + image);
  expect(rebuilt.calls).not.toContain("hub setup");
});

test("an existing hub never starts with a replacement volume or regenerated password", () => {
  using f = fixture();
  expect(f.run().code).toBe(0);
  for (const volume of ["demo_data", "demo_postgres"]) {
    const blocked = f.run({ MISSING_VOLUME: volume });
    expect(blocked.code).not.toBe(0);
    expect(blocked.calls).not.toContain("compose.yaml up");
  }
  rmSync(join(f.destination, ".env"));
  expect(f.run().output).toContain("Restore the original .env");
  expect(() => f.file(".env")).toThrow();
});

test("re-running a bind installation keeps its mounts and refuses to guess a missing Compose file", () => {
  using f = fixture();
  expect(f.run().code).toBe(0);
  const file = join(f.destination, "compose.yaml");
  const legacy = f.file("compose.yaml").split("\nvolumes:")[0]!.replace("- data:", "- ./data:").replace("- postgres:", "- ./postgres:");
  writeFileSync(file, legacy);
  const repeat = f.run();
  expect(repeat.code, repeat.output).toBe(0);
  expect(f.file("compose.yaml")).toBe(legacy);
  expect(repeat.calls).not.toMatch(/volume inspect|--entrypoint|hub setup/);
  rmSync(file);
  expect(f.run().output).toContain("Restore the original compose.yaml");
});

test("a refused setup leaves nothing behind, so the next run sets the domain up", () => {
  using f = fixture();
  const refused = f.run({ SETUP_REFUSED: "The domain name is too long." });
  expect(refused.code).toBe(1);
  expect(refused.output).toContain("The domain name is too long.");
  expect(() => f.file("setup.txt")).toThrow();
  writeFileSync(join(f.destination, "mock-volume/config.json"), "custom");
  const again = f.run();
  expect(f.file("mock-volume/config.json")).toBe("custom");
  expect(again.code, again.output).toBe(0);
  expect(f.file("setup.txt")).toBe("keep-private\n");
});

test("a private fork can use stdin and fall back to the signed x64 release, without forwarding credentials", () => {
  using f = fixture();
  const result = f.run({ PRIVATE: "1", COVE_RELEASE_REPOSITORY: "My-Org/Backend", ARCH: "x86_64", PULL_FAIL: "1" }, ["--token"], secret + "\r\n");
  expect(result.code, result.output).toBe(0);
  const image = "ghcr.io/my-org/cove-hub:" + version;
  expect(result.calls).toContain("docker pull --platform linux/amd64 " + image);
  expect(result.calls).toContain("docker build --platform linux/amd64 --tag " + image);
  expect(result.calls).toContain("saved");
  expect(JSON.parse(f.file("mock-volume/config.json")).release.repository).toBe("My-Org/Backend");
  expect(f.file("mock-volume/config.json")).not.toContain(secret);
});

test("direct installs use the optional environment token and never launch Docker", () => {
  using f = fixture();
  const result = f.run({ PRIVATE: "1", COVE_GITHUB_TOKEN: secret, COVE_DATABASE_URL: "postgres://fixture/db" }, ["--direct"]);
  expect(result.code, result.output).toBe(0);
  expect(result.calls).not.toContain("docker ");
  expect(f.file("runtime/THIRD_PARTY_NOTICES.md")).toBe(readFileSync(join(f.assets, "THIRD_PARTY_NOTICES.md"), "utf8"));
  expect(result.calls).toContain("saved");
  expect(result.calls).toContain("systemctl --user enable");
  expect(f.file("config.json")).not.toContain(secret);
});

test("a corrupt notice stops the fallback image build", () => {
  using f = fixture();
  writeFileSync(join(f.assets, "THIRD_PARTY_NOTICES.md"), "corrupt");
  const bad = f.run({ PULL_FAIL: "1" });
  expect(bad.code).not.toBe(0);
  expect(bad.output).toContain("Bad checksum or size for THIRD_PARTY_NOTICES.md");
  expect(bad.calls).not.toMatch(/docker build|compose.yaml up/);
});

test("blank explicit tokens and invalid fallback assets fail before starting the hub", () => {
  using f = fixture();
  expect(f.run({}, ["--token"], "\n").code).not.toBe(0);
  expect(f.run({}, ["--token", secret]).code).not.toBe(0);
  writeFileSync(join(f.assets, "cove-linux-arm64"), "corrupt");
  const bad = f.run({ PULL_FAIL: "1" });
  expect(bad.code).not.toBe(0);
  expect(bad.output).toContain("Bad checksum");
  expect(bad.calls).not.toMatch(/docker build|compose.yaml up/);
});

test("the OpenSSH fallback verifies the binary even if a tampered file matches the manifest", () => {
  using f = fixture();
  f.stub("openssl", 'if [ "$1" = pkey ]; then exit 1; fi; exec /usr/bin/openssl "$@"');
  const name = "cove-linux-arm64";
  const manifestPath = join(f.assets, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const bytes = readFileSync(join(f.assets, name));
  const corrupt = Buffer.concat([bytes, Buffer.from("# altered\n")]);
  const replace = (data: Buffer) => {
    writeFileSync(join(f.assets, name), data);
    manifest.files[name] = { size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
    writeFileSync(manifestPath, JSON.stringify(manifest));
  };
  replace(corrupt);
  const bad = f.run({ PULL_FAIL: "1" });
  expect(bad.code).not.toBe(0);
  expect(bad.output).toContain("Invalid OpenSSH release signature");
  expect(bad.calls).not.toContain("docker build");
  replace(bytes);
  const ok = f.run({ PULL_FAIL: "1" });
  expect(ok.code, ok.output).toBe(0);
});
