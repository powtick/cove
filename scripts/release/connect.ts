// App Store Connect team keys. Keep the JWT in the HTTP client and refresh it for each request.
import { sign } from "node:crypto";
import { z } from "zod";
import { type ApiKey, maskCredential } from "./common.js";

const TOKEN_TTL_SECONDS = 600;
const APPS_LIMIT = 2;
const BETA_GROUPS_LIMIT = 200;
// Request a second match to detect an ambiguous version before assigning it.
const BUILD_LIMIT = 2;
const REQUEST_TIMEOUT_MS = 30_000;
const DISTRIBUTE_DEADLINE_MS = 30 * 60_000;
const POLL_INITIAL_MS = 5_000;
const POLL_MAX_MS = 30_000;

type Filters = Record<string, string>;
export interface ApiRequest {
  get(resource: string, filters: Filters, limit: number): Promise<unknown>;
  post(resource: string, body: object): Promise<void>;
}

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function token(key: ApiKey, seconds: number): string {
  const header = encode({ alg: "ES256", kid: key.id, typ: "JWT" });
  const payload = encode({ iss: key.issuer, iat: seconds, exp: seconds + TOKEN_TTL_SECONDS, aud: "appstoreconnect-v1" });
  const data = `${header}.${payload}`;
  const signature = sign("sha256", Buffer.from(data), { key: key.privateKey, dsaEncoding: "ieee-p1363" });
  return `${data}.${signature.toString("base64url")}`;
}

export function connect(key: ApiKey): ApiRequest {
  const endpoint = (resource: string) => new URL(`https://api.appstoreconnect.apple.com/v1/${resource}`);
  async function send(url: URL, options: { method: "GET" } | { method: "POST"; body: string }) {
    const jwt = token(key, Math.floor(Date.now() / 1000));
    maskCredential(jwt);
    const response = await fetch(url, {
      ...options,
      headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const error = z.object({ errors: z.array(z.object({ code: z.string(), title: z.string() })) }).safeParse(await response.json().catch(() => null));
      const first = error.data?.errors[0];
      throw new Error(`App Store Connect ${url.pathname} HTTP ${response.status}${first ? ` — ${first.code} ${first.title}` : ""}`);
    }
    return response;
  }

  return {
    async get(resource, filters, limit) {
      const url = endpoint(resource);
      for (const [name, value] of Object.entries(filters)) url.searchParams.set(`filter[${name}]`, value);
      url.searchParams.set("limit", String(limit));
      return (await send(url, { method: "GET" })).json();
    },
    async post(resource, body) {
      await send(endpoint(resource), { method: "POST", body: JSON.stringify(body) });
    },
  };
}

const id = z.string().regex(/^[\w-]+$/);
const apps = z.object({ data: z.array(z.object({ id, attributes: z.object({ bundleId: z.string() }) })) });
const groups = z.object({
  data: z.array(z.object({ id, attributes: z.object({ isInternalGroup: z.boolean(), hasAccessToAllBuilds: z.boolean() }) })),
  links: z.object({ next: z.string().nullish() }).optional(),
});
const builds = z.object({
  data: z.array(z.object({ id, attributes: z.object({ version: z.string(), processingState: z.enum(["PROCESSING", "VALID", "FAILED", "INVALID"]), expired: z.boolean().optional() }) })),
});

interface Destination {
  app: string;
  group: string;
  automatic: boolean;
}

// Resolve before archiving. Never create records, change distribution settings, or pick an arbitrary group.
export async function destination(request: ApiRequest, bundleId: string, groupId?: string): Promise<Destination> {
  const records = apps.parse(await request.get("apps", { bundleId }, APPS_LIMIT));
  const app = records.data.find((entry) => entry.attributes.bundleId === bundleId);
  if (!app) throw new Error(`No App Store Connect app visible for ${bundleId}. Check the API team's access and existing app record before uploading.`);
  const candidates = groups.parse(await request.get("betaGroups", { app: app.id, isInternalGroup: "true", ...(groupId ? { id: groupId } : {}) }, BETA_GROUPS_LIMIT));
  const internal = candidates.data.filter((g) => g.attributes.isInternalGroup && (!groupId || g.id === groupId));
  const [group] = internal;
  if (!group) throw new Error("No matching internal TestFlight group. Check the app, permissions and COVE_ASC_GROUP_ID.");
  if (internal.length !== 1 || candidates.links?.next) throw new Error(`Set COVE_ASC_GROUP_ID to one internal group ID (${internal.map((g) => g.id).join(", ")}).`);
  return { app: app.id, group: group.id, automatic: group.attributes.hasAccessToAllBuilds };
}

async function findBuild(request: ApiRequest, filters: Filters) {
  const { data } = builds.parse(await request.get("builds", filters, BUILD_LIMIT));
  if (data.length > 1) throw new Error("App Store Connect returned multiple matching builds.");
  return data[0];
}

interface Poll {
  now(): number;
  wait(ms: number): Promise<void>;
}

// An accepted upload becomes visible asynchronously. Only wait for processing and group visibility.
// Never repeat an upload, an assignment or a failed API call.
export async function distribute(request: ApiRequest, target: Destination, version: string, number: string, poll: Poll): Promise<void> {
  const filters = { app: target.app, "preReleaseVersion.platform": "IOS", "preReleaseVersion.version": version, version: number };
  const deadline = poll.now() + DISTRIBUTE_DEADLINE_MS;
  let assigned: string | undefined;
  let delay = POLL_INITIAL_MS;
  while (poll.now() < deadline) {
    const build = await findBuild(request, filters);
    if (build && (build.attributes.version !== number || (assigned && build.id !== assigned))) throw new Error("App Store Connect returned a different build.");
    if (build && build.attributes.processingState !== "PROCESSING") {
      if (build.attributes.processingState !== "VALID" || build.attributes.expired) throw new Error(`Build ${number} failed processing or expired. Check TestFlight.`);
      const attached = await findBuild(request, { ...filters, betaGroups: target.group });
      if (attached?.id === build.id) return;
      if (!target.automatic && !assigned) {
        await request.post(`builds/${build.id}/relationships/betaGroups`, { data: [{ type: "betaGroups", id: target.group }] });
        assigned = build.id;
      }
    }
    await poll.wait(delay);
    delay = Math.min(delay * 2, POLL_MAX_MS);
  }
  throw new Error(`Timed out waiting for TestFlight build ${number} or its group membership.`);
}
