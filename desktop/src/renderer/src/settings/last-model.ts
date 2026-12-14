import { modelPreferences } from "@design/fixtures/model-preferences.js";
import { create } from "zustand";
import type { ModelPick } from "../data/model-menu";

const storage = modelPreferences(globalThis.localStorage);
const useModels = create<ReadonlyMap<string, ModelPick>>(() => new Map());

export function useLastModel(agent: string) {
  return useModels((models) => models.get(agent) ?? storage.get(agent));
}

export function lastModel(agent: string) {
  return storage.get(agent);
}

export function rememberModel(agent: string, pick: ModelPick) {
  storage.set(agent, pick);
  useModels.setState((models) => new Map(models).set(agent, pick), true);
}
