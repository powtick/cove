// @ts-check
/** @typedef {{service: string|null, model: string, effort: string}} ModelPick */

/** Keep manual picks per agent, even if the next device can only offer a fallback.
 * @param {Pick<Storage, "getItem" | "setItem">} storage
 */
export function modelPreferences(storage) {
  /** @type {Map<string, ModelPick>} */
  const memory = new Map();
  /** @param {string} agent */
  const key = (agent) => `cove.model.${agent}`;
  return {
    /** @param {string} agent @returns {ModelPick | undefined} */
    get(agent) {
      if (memory.has(agent)) return memory.get(agent);
      try {
        const item = JSON.parse(storage.getItem(key(agent)) ?? "null");
        if (typeof item?.model === "string" && typeof item.effort === "string" && (item.service === null || typeof item.service === "string")) {
          memory.set(agent, item);
          return item;
        }
      } catch {
        // No usable preference in this browser.
      }
      return undefined;
    },
    /** @param {string} agent @param {ModelPick} pick */
    set(agent, { service, model, effort }) {
      const item = { service, model, effort };
      memory.set(agent, item);
      try {
        storage.setItem(key(agent), JSON.stringify(item));
      } catch {
        // The choice still applies in this window.
      }
    },
  };
}
