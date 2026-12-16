// Only the configured API receives credentials. Ignore URLs supplied by metadata, even for the first asset hop.
import * as z from "zod";
import type { ReleaseError } from "../../ops/index.js";
import { ED25519_SIG_BYTES, type SecretBox } from "../../platform/crypto.js";
import { HUB_TRANSPORT_TIMEOUT_MS, RELEASE_DOWNLOAD_MS, RELEASE_MAX_BYTES } from "../../shared/constants.js";
import { readJsonFile, writeJsonAtomic } from "../../shared/json-file.js";
import { desktopAsset, isDesktopFile, isNumericVersion, RELEASE_SIGNATURE, RELEASE_SSH_SIGNATURE, type ReleaseFile, type ReleaseTarget, releaseAsset, SSH_SUFFIX } from "../../shared/release.js";
import { SSH_SIGNATURE_LIMIT } from "../../shared/release-ssh.js";
import type { ReleaseSource } from "../boot/config.js";

const TokenFile = z.object({ source: z.string(), nonce: z.base64(), ciphertext: z.base64() });
const Release = z.object({
  tag_name: z
    .string()
    .startsWith("v")
    .refine((tag) => isNumericVersion(tag.slice(1))),
  assets: z.array(z.object({ id: z.int().positive(), name: z.string(), size: z.int() })),
});
export type RemoteRelease = Awaited<ReturnType<ReleaseClient["release"]>>;
type Asset = z.infer<typeof Release>["assets"][number];
export type ReleaseHttp = (url: string, init: RequestInit) => Promise<Response>;

export class ReleaseFailure extends Error {
  constructor(readonly reason: ReleaseError["reason"]) {
    super("release_check_failed");
  }
}

export function releaseSource(config: ReleaseSource, path: string, box: SecretBox, http: ReleaseHttp) {
  const source = config.api_url.replace(/\/$/, "") + "/repos/" + config.repository + "/releases/";
  const id = "release-token:" + source;
  return {
    async save(token: string) {
      const { nonce, ciphertext } = box.seal(id, token);
      await writeJsonAtomic(path, { source, nonce: Buffer.from(nonce).toString("base64"), ciphertext: Buffer.from(ciphertext).toString("base64") });
    },
    async open(signal: AbortSignal) {
      const file = await readJsonFile(path, TokenFile);
      let token: string | undefined;
      if (!file.ok && file.kind !== "missing") throw new ReleaseFailure("unauthorized");
      // Switching to a public mirror must never forward the private repository's token.
      if (file.ok && file.value.source === source) {
        token = box.open(id, { nonce: Buffer.from(file.value.nonce, "base64"), ciphertext: Buffer.from(file.value.ciphertext, "base64") });
        if (!token) throw new ReleaseFailure("unauthorized");
      }
      return new ReleaseClient(source, http, signal, token);
    },
  };
}

function redirect(current: URL, location: string | null) {
  if (!location) throw new ReleaseFailure("network");
  const next = new URL(location, current);
  if (next.username || next.password || (next.protocol !== "https:" && !(current.protocol === "http:" && next.protocol === "http:"))) throw new ReleaseFailure("network");
  return next;
}

class ReleaseClient {
  constructor(
    private readonly source: string,
    private readonly http: ReleaseHttp,
    private readonly signal: AbortSignal,
    private readonly token?: string,
  ) {}

  async #get(path: string, asset: boolean) {
    let url = new URL(path, this.source);
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(asset ? RELEASE_DOWNLOAD_MS : HUB_TRANSPORT_TIMEOUT_MS)]);
    for (let hop = 0; hop <= 5; hop++) {
      const headers = new Headers({ Accept: asset ? "application/octet-stream" : "application/vnd.github+json", "User-Agent": "cove-hub" });
      if (hop === 0 && this.token) headers.set("Authorization", "Bearer " + this.token);
      const response = await this.http(url.href, { signal, headers, redirect: "manual" });
      if (response.status === 200) return response;
      await response.body?.cancel();
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        url = redirect(url, response.headers.get("Location"));
        continue;
      }
      if (response.status === 401 || response.status === 403) throw new ReleaseFailure("unauthorized");
      if (response.status === 404) throw new ReleaseFailure("not_found");
      break;
    }
    throw new ReleaseFailure("network");
  }

  async #body(asset: Asset, limit: number) {
    if (asset.size <= 0 || asset.size > limit) throw new ReleaseFailure("network");
    const result = await this.#get(`assets/${asset.id}`, true);
    if (!result.body) throw new ReleaseFailure("network");
    return result.body;
  }

  async #bytes(asset: Asset, limit: number) {
    const body = await this.#body(asset, limit);
    const bytes = new Uint8Array(asset.size);
    let offset = 0;
    for await (const chunk of body) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== asset.size) throw new ReleaseFailure("network");
    return bytes;
  }

  async release(current?: string) {
    const response = await this.#get(current ? "tags/v" + current : "latest", false);
    const metadata = Release.parse(await response.json());
    const version = metadata.tag_name.slice(1);
    if (current && version !== current) throw new ReleaseFailure("not_found");
    const find = (name: string) => metadata.assets.find((a) => a.name === name);
    const zip = find(desktopAsset(version));
    const ssh = find(desktopAsset(version) + SSH_SUFFIX);
    return {
      version,
      desktop:
        zip &&
        ssh &&
        (async () => ({
          signature: await this.#bytes(ssh, SSH_SIGNATURE_LIMIT),
          size: zip.size,
          body: await this.#body(zip, RELEASE_MAX_BYTES),
        })),
      hasSsh: (target: ReleaseTarget) => metadata.assets.some((asset) => asset.name === releaseAsset(target, RELEASE_SSH_SIGNATURE)),
      readFile: async (file: ReleaseFile) => {
        if (isDesktopFile(file.file)) return undefined;
        const asset = find(releaseAsset(file.target, file.file));
        if (!asset && file.file === RELEASE_SSH_SIGNATURE) return undefined;
        if (!asset) throw new ReleaseFailure("not_found");
        if (file.file === RELEASE_SIGNATURE && asset.size !== ED25519_SIG_BYTES) throw new ReleaseFailure("network");
        // Raw Ed25519 needs the complete binary. The desktop ZIP only uses the streaming path above.
        return this.#bytes(asset, file.file === RELEASE_SSH_SIGNATURE ? SSH_SIGNATURE_LIMIT : RELEASE_MAX_BYTES);
      },
    };
  }
}
