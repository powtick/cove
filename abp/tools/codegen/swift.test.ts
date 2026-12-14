import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SwiftEmitter } from "./swift/emit.js";
import { generateSwift, renderSwift, type Schema } from "./swift/index.js";
import { Model } from "./swift/model.js";
import { SampleMaker } from "./swift/samples.js";

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "abp-swift-codegen-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SAMPLE_PRODUCT_SCHEMAS: Readonly<Record<string, Schema>> = {
  Actor: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "Actor.json",
    anyOf: [
      {
        type: "object",
        properties: {
          kind: { type: "string", const: "member" },
          member: { type: "string", minLength: 1, maxLength: 64 },
        },
        required: ["kind", "member"],
      },
      {
        type: "object",
        properties: {
          kind: { type: "string", const: "system" },
        },
        required: ["kind"],
      },
    ],
  },
  AccessRule: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "AccessRule.json",
    anyOf: [
      { type: "string", const: "all" },
      {
        type: "object",
        properties: {
          members: { type: "array", items: { type: "string" } },
        },
        required: ["members"],
      },
    ],
  },
  PlatformKind: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "PlatformKind.json",
    type: "string",
    examples: ["macos", "linux", "ios"],
    description: "Device platform. Unknown values are treated as `linux`.",
  },
  AtriumSession: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "AtriumSession.json",
    type: "object",
    properties: {
      summary: { $ref: "SessionSummary.json" },
      actor: { $ref: "Actor.json" },
      platform: { $ref: "PlatformKind.json" },
      access: { $ref: "AccessRule.json" },
      opened_at: { type: "string", format: "date-time" },
      note: { type: ["string", "null"] },
      service: { type: ["string", "null"] },
      load: {
        type: "array",
        prefixItems: [{ type: "number" }, { type: "number" }, { type: "number" }],
        items: false,
        minItems: 3,
        maxItems: 3,
      },
      raw: { type: "string", contentEncoding: "base64" },
      extra_json: { $ref: "JsonValue.json" },
      config: { type: "object", additionalProperties: { type: "string" } },
    },
    required: ["summary", "actor", "platform", "access", "opened_at", "service", "load"],
  },
  MemberId: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "MemberId.json",
    type: "string",
  },
};

test("a public array limit comes from the field's maxItems and cannot silently lose its bound", () => {
  const list = { type: "array", items: { type: "string" } };
  const schema = { type: "object", properties: { recent: { ...list, maxItems: 7 }, active: list } };
  const emitter = new SwiftEmitter(new Model(new Map([["History", schema]])));
  expect(emitter.maxItemsExtension("History", "recent", "maxRecent")).toContain("public static let maxRecent = 7");
  expect(() => emitter.maxItemsExtension("History", "active", "maxActive")).toThrow("History.active");
});

describe("product Swift codegen", () => {
  test("patterned strings use their examples for samples and keep their Swift string type", () => {
    const id = { type: "string", pattern: "^m[0-9]+$", examples: ["m42", "m1"] };
    const schemas = new Map<string, Schema>([
      ["MemberId", id],
      ["Member", { type: "object", properties: { id }, required: ["id"] }],
    ]);
    const { files } = renderSwift(schemas, { module: "AtriumKit" });
    expect(files.get("MemberId.swift")).toContain("public typealias MemberId = String");
    expect(files.get("Member.swift")).toContain("public var id: String");
    expect(new SampleMaker(schemas).inputs("MemberId", id).map(({ input }) => input)).toEqual(["m42", "m1"]);
  });

  test("renders product module importing AgentBridgeKit and referencing foundation & ABP types", () => {
    const schemas = new Map(Object.entries(SAMPLE_PRODUCT_SCHEMAS));
    const { files } = renderSwift(schemas, { module: "AtriumKit" });

    expect([...files.keys()].sort()).toEqual(["AccessRule.swift", "Actor.swift", "AtriumSession.swift", "MemberId.swift", "PlatformKind.swift"]);

    const sessionSwift = files.get("AtriumSession.swift")!;
    expect(sessionSwift).toContain("// @generated for AtriumKit by ABP Swift codegen. Do not edit.");
    expect(sessionSwift).toContain("// swift-format-ignore-file");
    expect(sessionSwift).toContain("import AgentBridgeKit\nimport Foundation");
    expect(sessionSwift).toContain("public var summary: SessionSummary");
    expect(sessionSwift).toContain("public var actor: Actor");
    expect(sessionSwift).toContain("public var openedAt: Timestamp");
    expect(sessionSwift).toContain("public var note: Patch<String>");
    expect(sessionSwift).toContain("public var service: String?");
    expect(sessionSwift).toContain("try c.decodeNullable(String.self, forKey: .service)");
    expect(sessionSwift).toContain("try c.decodePatch(String.self, forKey: .note)");
    expect(sessionSwift).toContain("public var load: [Double]");
    expect(sessionSwift).toContain("self.load.count < 3");
    expect(sessionSwift).toContain("self.load.count > 3");
    expect(sessionSwift).toContain("public var raw: Data?");
    expect(sessionSwift).toContain("public var extraJson: JSONValue?");

    const accessSwift = files.get("AccessRule.swift")!;
    expect(accessSwift).toContain("case all");
    expect(accessSwift).toContain("case members([String])");

    const actorSwift = files.get("Actor.swift")!;
    expect(actorSwift).toContain("value.utf16.count < 1");
    expect(actorSwift).toContain("value.utf16.count > 64");

    const platformSwift = files.get("PlatformKind.swift")!;
    expect(platformSwift).toContain("public struct PlatformKind: RawRepresentable");
    expect(platformSwift).toContain("public var normalized: PlatformKind");

    const aliasSwift = files.get("MemberId.swift")!;
    expect(aliasSwift).toContain("public typealias MemberId = String");
  });

  test("generateSwift writes files, verifies --check, removes stale files, and supports registry output", () => {
    withTempDir((dir) => {
      const schemaDir = join(dir, "schema");
      const outDir = join(dir, "Sources/AtriumKit/Generated");
      const registryOut = join(dir, "Tests/AtriumKitTests/Generated/SchemaTypes.swift");
      mkdirSync(schemaDir, { recursive: true });
      for (const [name, schema] of Object.entries(SAMPLE_PRODUCT_SCHEMAS)) {
        writeFileSync(join(schemaDir, `${name}.json`), `${JSON.stringify(schema, null, 2)}\n`);
      }

      const first = generateSwift({ schemaDir, outDir, module: "AtriumKit", registryOut });
      expect(first.ok).toBe(true);
      expect(first.total).toBe(6);
      expect(first.changed.length).toBe(6);
      expect(first.stale.length).toBe(0);
      expect(existsSync(registryOut)).toBe(true);
      expect(readFileSync(registryOut, "utf8")).toContain("import AtriumKit");
      expect(readFileSync(registryOut, "utf8")).toContain("import AgentBridgeKit");

      const checkFresh = generateSwift({ schemaDir, outDir, module: "AtriumKit", registryOut, check: true });
      expect(checkFresh.ok).toBe(true);
      expect(checkFresh.changed).toEqual([]);
      expect(checkFresh.stale).toEqual([]);

      // Drift detection on edited generated file and stale leftover file.
      const staleFile = join(outDir, "Obsolete.swift");
      writeFileSync(staleFile, "// old\n");
      writeFileSync(join(outDir, "MemberId.swift"), "// hand edited\n");
      const checkStale = generateSwift({ schemaDir, outDir, module: "AtriumKit", registryOut, check: true });
      expect(checkStale.ok).toBe(false);
      expect(checkStale.stale).toEqual([staleFile]);
      expect(checkStale.changed).toEqual([join(outDir, "MemberId.swift")]);

      // Regenerating fixes both.
      const regen = generateSwift({ schemaDir, outDir, module: "AtriumKit", registryOut });
      expect(regen.ok).toBe(true);
      expect(existsSync(staleFile)).toBe(false);
    });
  });

  test("CLI generates and checks a product schema directory", () => {
    withTempDir((dir) => {
      const schemaDir = join(dir, "schema");
      const outDir = join(dir, "Generated");
      mkdirSync(schemaDir, { recursive: true });
      for (const [name, schema] of Object.entries(SAMPLE_PRODUCT_SCHEMAS)) {
        writeFileSync(join(schemaDir, `${name}.json`), `${JSON.stringify(schema, null, 2)}\n`);
      }
      const cli = join(import.meta.dir, "swift.ts");
      const gen = Bun.spawnSync(["bun", cli, "--schema", schemaDir, "--out", outDir, "--module", "AtriumKit"]);
      expect(gen.exitCode).toBe(0);
      const ok = Bun.spawnSync(["bun", cli, "--schema", schemaDir, "--out", outDir, "--module", "AtriumKit", "--check"]);
      expect(ok.exitCode).toBe(0);

      writeFileSync(join(outDir, "Extra.swift"), "// stale\n");
      const fail = Bun.spawnSync(["bun", cli, "--schema", schemaDir, "--out", outDir, "--module", "AtriumKit", "--check"]);
      expect(fail.exitCode).toBe(1);
    });
  });
});
