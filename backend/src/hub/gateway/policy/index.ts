// The gateway's decisions, as pure logic: who is calling and what the hub stamps.
// The runtime around it (connections, lookups, audit, dispatch) is in `hub/gateway/`.

export * from "./decide.js";
export * from "./principal.js";
