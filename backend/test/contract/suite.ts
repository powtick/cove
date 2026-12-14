// Target adapters register explicit coverage. The same cases run through either implementation's dispatcher.
import { describe, test } from "bun:test";

import { type Milestone, OPS, type OpName, TOPICS, type Topic } from "../../src/ops/index.js";
import { type AcceptanceName, acceptance, acceptanceNames } from "./acceptance.js";
import { type ContractTarget, runCase } from "./case.js";
import { CASES, caseMilestone, ownerActor, pages, requestWrites } from "./cases.js";
import { type Actor, type Block, type Seed, standard, type Variant } from "./fixtures.js";
import { abpMethods, checkAbpPolicy, checkHandshake, checkHelloOrder, checkRestart, checkSessionStreams, checkStamps } from "./gateway.js";
import { operationFixtures } from "./operations.js";
import { checkRequestRecovery } from "./recovery.js";
import { checkIdempotency, checkPagination } from "./replay.js";
import { topicFixtures, topicNames } from "./topic-fixtures.js";
import { exerciseTopic, exerciseTopicSnapshot } from "./topics.js";

export type Scope =
  | { readonly blocks: readonly { readonly block: Block; readonly milestones: readonly Milestone[] }[] }
  | {
      readonly operations?: readonly OpName[];
      readonly topics?: readonly Topic[];
      readonly topicClientUpdates?: readonly Topic[];
      readonly topicSnapshots?: readonly Topic[];
      readonly gateway?: "handshake" | "full";
      readonly requestRecovery?: boolean;
      readonly actors?: readonly Actor[];
      readonly unavailableVariants?: readonly Variant[];
      readonly acceptance?: readonly AcceptanceName[];
    };

export interface ContractRegistration {
  readonly name: string;
  readonly scope: Scope;
  start(seed: Seed, block?: Block): Promise<ContractTarget>;
}

export async function withTarget(registration: ContractRegistration, seed: Seed, exercise: (target: ContractTarget) => Promise<void>, block?: Block): Promise<void> {
  const target = await registration.start(seed, block);
  try {
    await exercise(target);
  } finally {
    await target.close();
  }
}

function includesBlock(scope: Scope, block: Block, milestone: Milestone): boolean {
  return "blocks" in scope && scope.blocks.some((part) => part.block === block && part.milestones.includes(milestone));
}

function includesOp(scope: Scope, op: OpName, block: Block, milestone: Milestone): boolean {
  if ("blocks" in scope) return includesBlock(scope, block, milestone);
  return scope.operations?.includes(op) === true;
}

export function registerContract(registration: ContractRegistration): void {
  const { scope } = registration;
  const actorInScope = (actor: Actor) => "blocks" in scope || scope.actors === undefined || scope.actors.includes(actor);
  const seedInScope = (seed: Seed) => "blocks" in scope || seed.kind !== "variant" || scope.unavailableVariants?.includes(seed.variant) !== true;
  const matching = CASES.filter((c) => actorInScope(c.actor) && seedInScope(c.seed) && includesOp(scope, c.op, c.block, caseMilestone(c)));
  const operationsInScope = (op: OpName) => actorInScope(ownerActor(op)) && includesOp(scope, op, operationFixtures[op].block, OPS[op].milestone);
  const selectedTopics = topicNames.filter((topic) => ("blocks" in scope ? includesBlock(scope, topicFixtures[topic].block, TOPICS[topic].milestone) : scope.topics?.includes(topic) === true));
  const snapshotTopics = topicNames.filter((topic) => !("blocks" in scope) && scope.topicSnapshots?.includes(topic) === true);
  const gateway = "blocks" in scope ? (includesBlock(scope, "B1", "M1") ? "full" : undefined) : scope.gateway;
  const requestRecovery = "blocks" in scope ? includesBlock(scope, "B1", "M1") : scope.requestRecovery === true;
  const selectedAcceptance = acceptanceNames
    .filter((name) => seedInScope(acceptance[name].seed) && ("blocks" in scope ? includesBlock(scope, acceptance[name].block, acceptance[name].milestone) : scope.acceptance?.includes(name) === true))
    .map((name) => acceptance[name]);
  if (matching.length === 0 && selectedTopics.length === 0 && snapshotTopics.length === 0 && gateway === undefined && !requestRecovery && selectedAcceptance.length === 0)
    throw new Error(`${registration.name} selected no contract cases`);

  const run = (name: string, seed: Seed, exercise: (target: ContractTarget) => Promise<void>, block?: Block): void => {
    test(name, () => withTarget(registration, seed, exercise, block));
  };

  describe(`contract / ${registration.name}`, () => {
    for (const c of matching) run(`${c.block} ${c.op}: ${c.title}`, c.seed, (target) => runCase(target, c), c.block);
    for (const op of pages.filter(operationsInScope))
      run(`${op}: walks opaque cursors without loss or duplicates`, { kind: "pagination", op }, (target) => checkPagination(target, op), operationFixtures[op].block);
    for (const op of requestWrites.filter(operationsInScope))
      run(`${op}: repeats a request id without making a second result`, standard, (target) => checkIdempotency(target, op), operationFixtures[op].block);

    for (const topic of selectedTopics) {
      const clientOnly = !("blocks" in scope) && scope.topicClientUpdates?.includes(topic) === true;
      const title = clientOnly ? "initial values, changes from client operations and reconnect" : "initial values, live changes and reconnect";
      run(`${topic}: ${title}`, { kind: "topic", topic }, (target) => exerciseTopic(target, topic, clientOnly ? "client" : "all"), topicFixtures[topic].block);
    }
    for (const topic of snapshotTopics) {
      run(`${topic}: each fresh connection gets a full snapshot`, { kind: "topic", topic }, (target) => exerciseTopicSnapshot(target, topic), topicFixtures[topic].block);
    }
    if (requestRecovery) run("B1: reconciles unknown to done after reconnect without replaying the mutation", { kind: "request_recovery" }, checkRequestRecovery);
    for (const c of selectedAcceptance) run(`${c.block}: ${c.title}`, c.seed, c.run, c.block);
    if (gateway !== undefined) {
      run("B1: requires and negotiates hello before dispatch", standard, checkHandshake);
      run("B1: hello before ABP initialize is refused", standard, checkHelloOrder);
    }
    if (gateway === "full") {
      for (const method of abpMethods) run(`B1: ${method} follows gateway policy`, { kind: "gateway" }, (target) => checkAbpPolicy(target, method));
      run("B1: strips untrusted _cove extensions and stamps the actor", { kind: "gateway" }, checkStamps);
      run("B1: every client sees the same session feed on three connections", { kind: "topic", topic: "sessions" }, checkSessionStreams);
      run("B1: restarting the hub invalidates the old epoch, not the session store", { kind: "topic", topic: "sessions" }, checkRestart);
    }
  });
}
