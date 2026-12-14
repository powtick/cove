/**
 * The aggregator of the Agent Bridge Protocol: several bridges shown to
 * clients as one bridge (`bridge.hosts@1`), with optional mirrors that
 * answer reads while an upstream is away, and the stores of hosted
 * upstreams, whose machines keep none (`bridge.hosted_store@1`).
 *
 * {@link AggregatorEngine} is a pure state machine; {@link Aggregator}
 * connects it to interfaces the product implements (`Clients`,
 * `Upstreams`, a `Store` for mirrors, `Extensions`, `Clock`). Which
 * upstreams it covers, how it reaches and authenticates them, and who may
 * use it are the product's.
 */

export { compareSummaries } from "@agent-bridge/bridge";
export * from "./driver.js";
export * from "./engine.js";
export { PENDING_META_CURSOR } from "./hosted.js";
export { inScope, neverOpened, unionCapabilities, unreachableSummary } from "./list.js";
export { MIRROR_BASE } from "./mirror.js";
export * from "./types.js";
