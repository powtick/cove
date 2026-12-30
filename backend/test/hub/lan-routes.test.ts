import { expect, test } from "bun:test";
import { prepareAddresses } from "../../src/hub/boot/addresses.js";
import { parseHubRunArgs } from "../../src/hub/boot/command.js";
import { resolveHubConfig } from "../../src/hub/boot/config.js";
import { connectLink, parseConnectLink } from "../../src/ops/link.js";
import { readProcessEnv } from "../../src/shared/env.js";
import { FakeScheduler } from "./support/fakes.js";

const lan = "192.168.1.20:47600";
const relay = "relay.example:443";
const base = { database_url: "postgres://db.invalid/cove" };

test("explicit LAN and optional relay survive pairing without interface discovery or a new link version", async () => {
  const { hub } = readProcessEnv({ COVE_HUB_LAN_ADDR: lan, COVE_HUB_RELAY_ADDR: relay });
  const result = resolveHubConfig([hub, { ...base, addrs: ["auto"] }]);
  if (!result.ok) throw new Error(result.error);
  const fingerprint = Buffer.alloc(32).toString("base64");
  const { hub: advertised, onHostAddresses } = await prepareAddresses(
    result.config,
    {
      scheduler: new FakeScheduler(() => 0),
      readNetworkHosts: () => {
        throw new Error("unexpected scan");
      },
    },
    { id: "hub", version: "1.0.0", install: "docker", fingerprint },
    "unused",
  );
  expect(onHostAddresses).toBeUndefined();
  expect(advertised).toMatchObject({ lan_first: true, addrs: [lan, relay] });
  const target = { hub_id: advertised.id, addrs: advertised.addrs, lan_first: advertised.lan_first, fingerprint };
  const link = connectLink(target);
  expect(new URL(link).searchParams.getAll("addr")).toEqual([lan, relay]);
  expect(parseConnectLink(link)).toEqual({ ok: true, target });
  const old = link.replace("&lan_first=1", "");
  expect(parseConnectLink(old)).toEqual({ ok: true, target: { hub_id: "hub", addrs: [lan, relay], fingerprint } });
  const cli = parseHubRunArgs(["--lan-addr", lan]);
  if (!cli.ok) throw new Error(cli.error);
  expect(resolveHubConfig([cli.values, hub, base])).toMatchObject({ ok: true, config: { lan_first: true, addrs: [lan] } });
});

test("ambiguous or invalid routes fail at configuration time", () => {
  for (const values of [{ relay_addr: relay }, { lan_addr: lan, relay_addr: lan }, { lan_addr: "auto" }, { lan_addr: lan, addrs: [relay] }, { lan_addr: lan, relay_addr: "no-port" }]) {
    expect(resolveHubConfig([{ ...base, ...values }]).ok).toBe(false);
  }
});
