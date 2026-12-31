import { expect, test } from "bun:test";
import { prepareAddresses } from "../../src/hub/boot/addresses.js";
import { parseHubRunArgs } from "../../src/hub/boot/command.js";
import { addressesOf, resolveHubConfig } from "../../src/hub/boot/config.js";
import { connectLink, parseConnectLink } from "../../src/ops/link.js";
import { readProcessEnv } from "../../src/shared/env.js";
import { FakeScheduler } from "./support/fakes.js";

const lan = "192.168.1.20:47600";
const relay = "relay.example:443";
const base = { database_url: "postgres://db.invalid/cove" };

test("the optional relay supplements discovery and stays last even when also configured as direct", async () => {
  const hosts = ["192.168.1.20", "100.64.0.1"];
  const defaults = resolveHubConfig([base]);
  if (!defaults.ok) throw new Error(defaults.error);
  expect(addressesOf(defaults.config, hosts)).toEqual([lan, "100.64.0.1:47600"]);
  const { hub } = readProcessEnv({ COVE_HUB_RELAY_ADDR: relay });
  const result = resolveHubConfig([hub, base]);
  if (!result.ok) throw new Error(result.error);
  const fingerprint = Buffer.alloc(32).toString("base64");
  const { hub: advertised } = await prepareAddresses(
    result.config,
    { scheduler: new FakeScheduler(() => 0), readNetworkHosts: async () => hosts },
    { id: "hub", version: "1.0.0", install: "direct", fingerprint },
    "unused",
  );
  expect(advertised).toMatchObject({ addrs: [lan, "100.64.0.1:47600", relay], relay_addr: relay });
  expect(addressesOf({ ...result.config, relay_addr: lan }, hosts)).toEqual(["100.64.0.1:47600", lan]);
  expect(addressesOf(result.config, [])).toEqual(["127.0.0.1:47600", relay]);
  const cli = parseHubRunArgs(["--relay-addr", relay, "--addr", relay, "--addr", lan]);
  if (!cli.ok) throw new Error(cli.error);
  const manual = resolveHubConfig([cli.values, base]);
  if (!manual.ok) throw new Error(manual.error);
  const addrs = addressesOf(manual.config, hosts);
  expect(addrs).toEqual([lan, relay]);
  const target = { hub_id: "hub", addrs, fingerprint };
  const link = connectLink({ ...target, relay_addr: relay });
  expect(new URL(link).searchParams.getAll("addr")).toEqual(addrs);
  expect(parseConnectLink(link)).toEqual({ ok: true, target: { ...target, relay_addr: relay } });
  expect(parseConnectLink(connectLink(target))).toEqual({ ok: true, target });
});

test("reject malformed direct and relay endpoints at startup", () => {
  for (const addr of ["abc/path:443", "user@host:443", "host?x:443", "x#y:443", "host:65536", "host:0", "[::zz]:443", "999.1.2.3:80"]) {
    for (const values of [{ relay_addr: addr }, { addrs: [addr] }]) expect(resolveHubConfig([values, base]).ok).toBe(false);
  }
  expect(resolveHubConfig([{ addrs: ["lan:47600", "localhost:443", "[::1]:443"] }, base]).ok).toBe(true);
});
