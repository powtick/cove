import { describe, expect, test } from "bun:test";

import { CONNECT_LINK_PREFIX, CONNECT_LINK_SCHEME, connectLink, parseConnectLink } from "../../src/ops/index.js";

const target = { hub_id: "0193b6a0-hub", addrs: ["192.168.1.20:47600", "hub.example.net:47600", "[fd00::1]:47600"], fingerprint: `${"Ab+/".repeat(10)}xyz=` };

describe("connect links", () => {
  test("round-trip, addresses in order", () => {
    const link = connectLink(target);
    expect(CONNECT_LINK_SCHEME).toBe("cove");
    expect(new URL(link).protocol).toBe(`${CONNECT_LINK_SCHEME}:`);
    expect(link.startsWith(`${CONNECT_LINK_PREFIX}v=1&`)).toBe(true);
    expect(parseConnectLink(link)).toEqual({ ok: true, target });
  });

  test("percent-encode the fingerprint", () => {
    expect(connectLink(target)).toContain("fp=Ab%2B%2F");
  });

  test("ignore unknown parameters, surrounding space and the scheme's case", () => {
    const link = `  ${connectLink(target).replace("cove://connect", "COVE://Connect")}&invite=later  `;
    expect(parseConnectLink(link)).toEqual({ ok: true, target });
  });

  test("tell a newer link from a broken one", () => {
    expect(parseConnectLink(connectLink(target).replace("v=1", "v=2"))).toEqual({ ok: false, reason: "newer" });
    expect(parseConnectLink(connectLink(target).replace("v=1", "v=x"))).toEqual({ ok: false, reason: "invalid" });
    expect(parseConnectLink("https://example.com/?hub=x")).toEqual({ ok: false, reason: "invalid" });
    expect(parseConnectLink(connectLink({ ...target, fingerprint: "short" }))).toEqual({ ok: false, reason: "invalid" });
    expect(parseConnectLink(connectLink(target).replace(/&addr=[^&]*/g, ""))).toEqual({ ok: false, reason: "invalid" });
  });
});
