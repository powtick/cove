import { type ClientHttp2Session, connect, type OutgoingHttpHeaders, sensitiveHeaders } from "node:http2";
import * as z from "zod";
import { APNS_JWT_REFRESH_MS, APNS_REQUEST_TIMEOUT_MS, SECOND_MS } from "../shared/constants.js";
import type { ApnsConfig, PushBody, PushMessage } from "../shared/schemas/push.js";
import { sealPush } from "./push-encryption.js";

export interface ApnsRegistration {
  readonly token: string;
  readonly environment: "sandbox" | "production";
  readonly public_key: Uint8Array;
  readonly key_id: string;
}

export interface ApnsDelivery {
  readonly message: PushMessage;
  readonly body: PushBody;
  readonly sound: boolean;
}

export type ApnsResult = { readonly invalid: false } | { readonly invalid: true; readonly timestamp?: number };
/** APNs explicitly declined the request, so retrying an alert cannot ring twice. */
export class ApnsRejected extends Error {
  override name = "apns_send_failed";
  constructor() {
    super("apns_send_failed");
  }
}

export interface MobilePush {
  send(target: ApnsRegistration, delivery: ApnsDelivery): Promise<ApnsResult>;
}

const ORIGINS = { sandbox: "https://api.sandbox.push.apple.com", production: "https://api.push.apple.com" };
const RESPONSE = z.object({ reason: z.string(), timestamp: z.number().optional() });
const MAX_BYTES = 4096;

function jwtPart(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function providerJwt(config: ApnsConfig, key: CryptoKey, at: number): Promise<string> {
  const input = `${jwtPart({ alg: "ES256", kid: config.key_id })}.${jwtPart({ iss: config.team_id, iat: Math.floor(at / SECOND_MS) })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input));
  return `${input}.${Buffer.from(signature).toString("base64url")}`;
}

function payload(reg: ApnsRegistration, { message, body, sound }: ApnsDelivery, random: (size: number) => Uint8Array): string {
  const alert = message.action === "posted";
  const aps = alert
    ? { alert: { "loc-key": `COVE_PUSH_${message.kind.toUpperCase()}` }, "mutable-content": 1, "thread-id": message.session, ...(sound && { sound: "default" }) }
    : { "content-available": 1 };
  if (message.action === "withdrawn") return JSON.stringify({ aps, cove: message });
  // Long titles still yield a generic alert the app can open.
  const encode = (content: PushBody) => JSON.stringify({ aps, cove: { ...message, sealed: sealPush(message, content, reg.public_key, random) } });
  const full = encode(body);
  if (Buffer.byteLength(full) <= MAX_BYTES) return full;
  const short = { title: "", device: "", agent: body.agent, interaction_kind: body.interaction_kind, preview: body.preview };
  const compact = encode({ ...short, background: body.background });
  return Buffer.byteLength(compact) <= MAX_BYTES ? compact : encode(short);
}

export class Apns implements MobilePush {
  readonly #sessions = new Map<string, ClientHttp2Session>();
  #jwt: { at: number; value: Promise<string> } | undefined;
  constructor(
    private readonly config: ApnsConfig,
    private readonly key: CryptoKey,
    private readonly now: () => number,
    private readonly random: (size: number) => Uint8Array,
    private readonly dial: (origin: string) => ClientHttp2Session = connect,
  ) {}

  async send(target: ApnsRegistration, delivery: ApnsDelivery): Promise<ApnsResult> {
    try {
      const at = this.now();
      if (!this.#jwt || at < this.#jwt.at || at - this.#jwt.at >= APNS_JWT_REFRESH_MS) this.#jwt = { at, value: providerJwt(this.config, this.key, at) };
      const alert = delivery.message.action === "posted";
      const headers: OutgoingHttpHeaders = {
        ":method": "POST",
        ":path": `/3/device/${target.token}`,
        authorization: `bearer ${await this.#jwt.value}`,
        "apns-topic": this.config.bundle_id,
        "apns-push-type": alert ? "alert" : "background",
        "apns-priority": alert ? "10" : "5",
        "apns-collapse-id": delivery.message.id,
        [sensitiveHeaders]: ["authorization", ":path"],
      };
      const data = payload(target, delivery, this.random);
      if (Buffer.byteLength(data) > MAX_BYTES) throw new Error();
      const reply = await post(this.#session(target.environment), headers, data);
      if (reply.status === 200) return { invalid: false };
      const reason = RESPONSE.safeParse(parseReason(reply.body));
      if (reply.status === 410 || (reply.status === 400 && reason.success && ["BadDeviceToken", "DeviceTokenNotForTopic"].includes(reason.data.reason))) {
        const timestamp = reason.success ? reason.data.timestamp : undefined;
        return { invalid: true, ...(timestamp !== undefined && { timestamp }) };
      }
      if (reply.status >= 400) throw new ApnsRejected();
    } catch (error) {
      if (error instanceof ApnsRejected) throw error;
      // Transport errors may include headers, the request path or payload. Only the fixed name leaves this boundary.
    }
    throw Object.assign(new Error("apns_send_failed"), { name: "apns_send_failed" });
  }

  close(): void {
    for (const session of this.#sessions.values()) session.destroy();
    this.#sessions.clear();
  }

  #session(environment: ApnsRegistration["environment"]): ClientHttp2Session {
    const current = this.#sessions.get(environment);
    if (current && !current.closed && !current.destroyed) return current;
    const session = this.dial(ORIGINS[environment]);
    session.on("error", () => session.destroy());
    session.on("goaway", () => session.close());
    this.#sessions.set(environment, session);
    return session;
  }
}

function parseReason(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function post(session: ClientHttp2Session, headers: OutgoingHttpHeaders, body: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const stream = session.request(headers);
    let status = 0;
    let response = "";
    stream.setEncoding("utf8");
    stream.setTimeout(APNS_REQUEST_TIMEOUT_MS, () => stream.destroy(new Error("apns_timeout")));
    stream.on("response", (h) => {
      status = Number(h[":status"]);
    });
    stream.on("data", (part: string) => {
      response += part;
    });
    stream.once("end", () => resolve({ status, body: response }));
    stream.once("error", reject);
    stream.once("close", () => reject(new Error("apns_closed")));
    stream.end(body);
  });
}
