import * as z from "zod";
import { modelProfile } from "../../ops/agents.js";
import { configureProvider, nativeOptions, providerTable } from "../../ops/model-config.js";
import type { ProviderModel } from "../../ops/types/provider.js";
import { parseToml } from "../../platform/agent-config.js";
import type { SealedSecret, SecretBox } from "../../platform/crypto.js";

const Secrets = z.record(z.string(), z.string());

export function configure(agent: string, text: string, apiKey?: string, previous?: z.infer<typeof Secrets>) {
  return configureProvider(parseToml, modelProfile(agent), text, apiKey, previous);
}

export function codexTable(text: string) {
  return providerTable(parseToml(text));
}

export function modelOptions(agent: string, text: string) {
  return nativeOptions(parseToml, modelProfile(agent), text);
}

export function validModel(agent: string, m: Pick<ProviderModel, "name" | "efforts" | "default_effort" | "other">): boolean {
  const profile = modelProfile(agent);
  if (!profile || !m.efforts.every((level) => profile.efforts.some((supported) => supported === level))) return false;
  return new Set(m.efforts).size === m.efforts.length && (m.default_effort === null ? m.efforts.length === 0 : m.efforts.includes(m.default_effort)) && modelOptions(agent, m.other ?? "").ok;
}

export function openSecrets(box: SecretBox, id: string, sealed: SealedSecret | undefined) {
  const raw = sealed && box.open(id, sealed);
  if (!raw) return undefined;
  try {
    return Secrets.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}
