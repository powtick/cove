// Network facts for the machine publishing the hub port. A VPN interface works without its vendor's CLI.
import { networkInterfaces, platform } from "node:os";
import * as z from "zod";
import { HUB_ADDRESS_INTERVAL_MS, TAILSCALE_STATUS_TIMEOUT_MS } from "../shared/constants.js";
import { type DetachedErrorSink, runDetached } from "../shared/detached.js";
import { InterfaceIpSchema, NetworkNameSchema } from "../shared/schemas/network.js";
import type { Scheduler } from "./clock.js";
import type { CommandRunner } from "./process.js";

type Interfaces = Record<string, readonly { address: string; internal: boolean }[] | undefined>;
// Container and host-only VM links have recognizable names. Ordinary LAN bridges and VPNs can use the same subnets.
const LOCAL_VIRTUAL_LINK = /^(?:docker_gwbridge|br-[0-9a-f]{12}|veth.*|virbr\d+(?:-nic)?|(?:docker|cni|cni-podman|podman|lxcbr|lxdbr|vboxnet|vmnet|vmenet)\d+)$/i;
const tailscaleStatus = z.object({
  BackendState: z.literal("Running"),
  Self: z.object({ DNSName: z.string(), TailscaleIPs: z.array(z.string()).optional() }),
  TailscaleIPs: z.array(z.string()).optional(),
  CurrentTailnet: z.object({ MagicDNSEnabled: z.boolean().optional() }).optional(),
});

/** The shared IPv4 range or the IPv6 prefix that Tailscale assigns to its nodes. */
function mayHaveMagicDns(ip: string): boolean {
  const second = Number(ip.split(".")[1]);
  return (ip.startsWith("100.") && second >= 64 && second < 128) || ip.toLowerCase().startsWith("fd7a:115c:a1e0:");
}

async function magicDns(runner: CommandRunner, ips: Set<string>, os: string): Promise<string | undefined> {
  const args = ["status", "--json", "--peers=false"];
  const options = { timeoutMs: TAILSCALE_STATUS_TIMEOUT_MS };
  let status = await runner.exec("tailscale", args, options);
  if (status.notFound && os === "darwin") status = await runner.exec("/Applications/Tailscale.app/Contents/MacOS/Tailscale", args, options);
  if (status.exitCode !== 0) return;
  const parsed = tailscaleStatus.safeParse(JSON.parse(status.stdout));
  if (!parsed.success || parsed.data.CurrentTailnet?.MagicDNSEnabled === false) return;
  const { Self, TailscaleIPs } = parsed.data;
  if (!(Self.TailscaleIPs ?? TailscaleIPs)?.some((ip) => ips.has(ip))) return;
  const name = Self.DNSName.replace(/\.$/, "").toLowerCase();
  if (NetworkNameSchema.safeParse(name).success) return name;
}

export async function networkHosts(runner: CommandRunner, interfaces: Interfaces = networkInterfaces(), os: string = platform()): Promise<string[]> {
  const ips = new Set<string>();
  for (const [name, entries] of Object.entries(interfaces)) {
    if (LOCAL_VIRTUAL_LINK.test(name)) continue;
    for (const { address, internal } of entries ?? []) {
      if (!internal && InterfaceIpSchema.safeParse(address).success) ips.add(address);
    }
  }
  const hosts = [...ips];
  if (hosts.some(mayHaveMagicDns)) {
    const name = await magicDns(runner, ips, os).catch(() => undefined);
    if (name) hosts.push(name);
  }
  return hosts;
}

/** Subscribers get the first nonempty sample and changes, with at most one read in flight. */
export function watchNetwork(options: {
  readonly scheduler: Scheduler;
  readonly initial?: readonly string[];
  readonly read: () => string[] | Promise<string[]>;
  readonly publish: (hosts: string[]) => void | Promise<void>;
  readonly onError: DetachedErrorSink;
}) {
  let current = new Set(options.initial);
  let stopped = false;
  let pending: Promise<void> | undefined;
  async function refresh() {
    const next = [...new Set(await options.read())];
    if (stopped || !next.length || (next.length === current.size && next.every((host) => current.has(host)))) return;
    await options.publish(next);
    current = new Set(next);
  }
  function sample() {
    if (pending || stopped) return;
    pending = refresh().finally(() => {
      pending = undefined;
    });
    runDetached("network_addresses", pending, options.onError);
  }
  const timer = options.scheduler.scheduleEvery(sample, HUB_ADDRESS_INTERVAL_MS);
  if (!options.initial) sample();
  return {
    idle: async () => pending,
    async stop() {
      stopped = true;
      timer.cancel();
      await pending;
    },
  };
}
