// The plugins of the contract: one library with two plugins, one of them installed, signed in and running, and one
// event it received. The mock hub answers from the same objects; the real hub runs a plugin in memory.
import type { JsonObject } from "@agent-bridge/protocol";

import { type PluginEventInput, type PluginManifest, PluginManifestSchema } from "../../src/ops/index.js";
import { ids, now } from "./fixtures.js";

export const pluginKey = "fixture";
export const libraryUrl = "https://git.example/fixture/plugins";
export const newLibraryUrl = "https://git.example/fixture/more";
export const packageRef = "f".repeat(64);
export const account = { id: "account-1", name: "Fixture account" };
export const iconPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const pluginManifest: PluginManifest = PluginManifestSchema.parse({
  schema: 1,
  id: "fixture",
  name: "Fixture plugin",
  description: "Receives and sends fixture messages",
  icon: "icon.png",
  version: "1.0.0",
  server: ["bun", "src/server.ts"],
  hosts: ["service.example"],
  login: true,
  config: [
    { key: "rooms", label: "Rooms", type: "list" },
    { key: "quiet", label: "Quiet", type: "switch" },
  ],
  events: [{ type: "message", name: "Message received", source_name: "Room" }],
  tools: [
    {
      name: "send",
      title: "Send a message",
      description: "Sends a message to a room.",
      access: "write",
      input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
  ],
});
export const otherManifest: PluginManifest = PluginManifestSchema.parse({ ...pluginManifest, id: "other", name: "Other plugin", icon: undefined, login: false, config: [], events: [] });
export const pluginSettings = { rooms: ["room-1"], quiet: false };
export const roomOptions = [
  { value: "room-1", label: "First room" },
  { value: "room-2", label: "Second room" },
];
export const pluginEvent: PluginEventInput = { id: "message-1", at: now, type: "message", source: { id: "room-1", name: "First room" }, title: "Hello from the fixture" };
export const toolResult = { content: [{ type: "text", text: "sent" }] };
export const loginStep: JsonObject = { kind: "form", fields: [{ key: "token", label: "Token", type: "password", required: true }] };

export const libraryFiles: Readonly<Record<string, JsonObject | Uint8Array>> = {
  "cove-library.json": { schema: 1, name: "Fixture library" },
  "plugins/fixture/cove-plugin.json": JSON.parse(JSON.stringify(pluginManifest)),
  "plugins/fixture/icon.png": iconPng,
  "plugins/other/cove-plugin.json": JSON.parse(JSON.stringify(otherManifest)),
};
export const upgradedManifest = { ...pluginManifest, version: "1.1.0" };
export const offered = { from: "library", library: ids.pluginLibrary, path: "plugins/other" } as const;
export const upgradeFrom = { from: "package", package: packageRef, path: "plugins/fixture" } as const;
