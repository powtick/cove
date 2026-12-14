// The recorder's last check of a fixture: nothing of the machine it was
// recorded on is left in it, base64 included.
import { describe, expect, test } from "bun:test";

import { decodeBase64Text, leftovers } from "../src/record/leftovers.js";

const samples = {
  linuxHome: "/home/someone/project",
  macHome: "/Users/someone/project",
  windowsHome: ["C:", "Users", "someone"].join("\\"),
  ip10: "10.1.2.3",
  ip172: "172.20.0.9",
  ip192: "192.168.0.1",
  email: "someone@mailhost.net",
  token: `sk-${"a".repeat(24)}`,
  github: `ghp_${"b".repeat(36)}`,
  aws: `AKIA${"C".repeat(16)}`,
  jwt: `eyJ${"x".repeat(10)}.eyJ${"y".repeat(10)}.${"z".repeat(10)}`,
  key: "-----BEGIN PRIVATE KEY-----",
};

const rules = (path: string, text: string) => leftovers(path, text).map((f) => f.rule);

describe("leftovers", () => {
  test("home directories, local addresses, emails and tokens are found", () => {
    expect(rules("a.json", `see ${samples.linuxHome} and ${samples.macHome}`)).toEqual(["home-path", "home-path"]);
    expect(rules("a.json", samples.windowsHome)).toEqual(["home-path"]);
    expect(rules("a.json", `${samples.ip10} ${samples.ip172} ${samples.ip192}`)).toEqual(["local-address", "local-address", "local-address"]);
    expect(rules("a.json", `mail ${samples.email}`)).toEqual(["email"]);
    for (const token of [samples.token, samples.github, samples.aws, samples.jwt, samples.key]) {
      expect(rules("a.jsonl", `{"x":"${token}"}`)).toEqual(["token"]);
    }
  });

  test("placeholders and look-alikes pass", () => {
    const clean = [
      "/path/to/user/.claude/projects and /path/to/repo",
      "http://127.0.0.1:47600/hooks and http://localhost:7777/hooks",
      "user@example.com, someone@example.org, noreply@mailhost.net",
      "session.steering@1.yaml and session.interrupt@1",
      '"zod@4.6.7", "@types/bun@1.4.5"',
      "version 10.1.2 and 1.10.0.4.2",
      "sk-short and eyJhbGciOiJIUzI1NiJ9 without dots",
    ].join("\n");
    expect(leftovers("a.json", clean)).toEqual([]);
  });

  test("base64 in JSON, JSON Lines and casts is decoded and checked, nested too", () => {
    const inner = btoa(JSON.stringify({ transcript_path: `${samples.linuxHome}/s.jsonl` }));
    expect(leftovers("bridge.jsonl", `{"body":"${inner}"}\n`)).toEqual([{ path: "bridge.jsonl", line: 1, rule: "home-path", encoded: true }]);
    const nested = btoa(JSON.stringify({ body: inner }));
    expect(rules("bridge.jsonl", `{"b":"${nested}"}`)).toEqual(["home-path"]);
    // Only files that hold base64 are decoded.
    expect(rules("notes.txt", `"${inner}"`)).toEqual([]);
  });

  test("the path of a file is checked too, as line 0", () => {
    expect(leftovers(`screens/${samples.email}.json`, "").map((f) => [f.line, f.rule])).toEqual([[0, "email"]]);
  });

  test("base64 decoding keeps only printable text", () => {
    expect(decodeBase64Text(btoa("hello there, terminal \x1b[0m"))).toBe("hello there, terminal \x1b[0m");
    expect(decodeBase64Text(btoa("\x00\x01\x02\x03\x04\x05\x06\x07"))).toBeUndefined();
    expect(decodeBase64Text("not base64 at all!")).toBeUndefined();
  });
});
