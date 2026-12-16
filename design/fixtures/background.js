// @ts-check
// Shared session index and preview events. Like attention.js, this never reads the clock or the DOM.
// The index and the transcript refer to the same objects by ABP ids, never by display name.
const HISTORY = 32; // MAX_ENDED_TASKS in @agent-bridge/protocol (status.background@1 ended.maxItems)
const groups = ["agent", "task", "monitor", "schedule"];

/** @param {any} item */
const failed = (item) => item.status === "failed" || (item.status !== "cancelled" && !!item.exit_code);
/** @param {any} item */
const ended = (item) => !!item.ended_at || failed(item) || ["completed", "cancelled"].includes(item.status);

/** @param {any} entry @param {string} fallbackName */
function backgroundLabel(entry, fallbackName) {
  if (entry.group === "agent") return entry.name || entry.type || fallbackName;
  return entry.label || entry.description || (entry.group === "schedule" ? entry.prompt?.split("\n")[0] : entry.command) || "";
}

/** @param {any} request */
const requestKey = (request) => JSON.stringify([request.id, request.occurrence]);

/** @param {any} state @param {any} previousBackground */
export function retainMissing(state, previousBackground) {
  const bg = state.background;
  if (!bg?.incomplete) return state;
  const active = bg.tasks ?? [];
  const known = new Set([...active, ...(bg.ended ?? [])].map((t) => t.id));
  const missing = (previousBackground?.tasks ?? []).filter((/** @type {any} */ t) => !known.has(t.id));
  return { ...state, background: { ...bg, tasks: [...active, ...missing] } };
}

export class BackgroundIndex {
  /** @param {any} data @param {string} fallbackName */
  constructor(data, fallbackName) {
    this.fallbackName = fallbackName;
    const { session, capabilities, state, interactions, items } = data;
    this.session = session;
    this.capabilities = capabilities;
    this.readOnly = false;
    this.interactions = interactions;
    this.items = items;
    this.stops = new Set();
    this.batch = new Set();
    this.errors = new Map();
    this.messages = new Map();
    this.state = state;
    this.byId = new Map();
    this.calls = new Map();
    this.index();
  }

  get pending() {
    return this.interactions.find((/** @type {any} */ x) => ["pending", "resolving"].includes(x.state));
  }

  index() {
    this.byId.clear();
    this.calls.clear();
    const bg = this.state.background ?? {};
    for (const item of this.items) {
      if (item.body.type !== "tool_call" || !item.body.subagent) continue;
      const { id } = item.body.subagent;
      this.calls.set(item.id, id);
      this.byId.set(id, { ...item.body.subagent, group: "agent", launch: item });
    }
    for (const a of this.state.subagents ?? []) {
      const launch = this.byId.get(a.id);
      this.byId.set(a.id, { ...launch, ...a, group: "agent", indexed: true, active: !ended(a) });
    }
    for (const task of [...(bg.tasks ?? []), ...(bg.ended ?? [])]) {
      if (task.kind === "subagent") {
        const agent = this.byId.get(task.id);
        const active = !bg.ended?.includes(task) && !ended(task) && (!agent?.indexed || agent.active);
        const entry = { ...task, name: task.label, ...agent, group: "agent", tracked: true, active };
        entry.status ??= active ? "running" : undefined;
        if (!active && task.status && ended(task)) entry.status = task.status;
        this.byId.set(task.id, entry);
        if (task.tool_call) this.calls.set(task.tool_call, task.id);
        continue;
      }
      const group = ["monitor", "schedule"].includes(task.kind) ? task.kind : "task";
      const active = !bg.ended?.includes(task) && !ended(task);
      const status = task.status ?? (active ? "running" : undefined);
      this.byId.set(task.id, { ...task, status, group, active });
      if (task.tool_call) this.calls.set(task.tool_call, task.id);
    }
    for (const e of this.byId.values()) {
      if (e.launch?.parent && !e.parent) e.parent = this.calls.get(e.launch.parent);
      e.displayName = backgroundLabel(e, this.fallbackName);
      e.failed = failed(e);
      e.dot = e.failed ? "err" : e.status === "running" ? "run" : "";
      if (!e.active) {
        this.stops.delete(e.id);
        this.batch.delete(e.id);
      }
    }
    for (const e of this.byId.values()) {
      if (!e.dot) continue;
      for (const ancestor of this.lineage(e.parent)) {
        if (!ancestor.dot || e.dot === "err") ancestor.dot = e.dot;
      }
    }
    for (const ancestor of this.lineage(this.pending?.subagent?.id)) {
      ancestor.dot = "wait";
      ancestor.request = this.pending;
    }
    for (const id of [...this.stops, ...this.batch]) {
      if (!this.byId.has(id)) {
        this.stops.delete(id);
        this.batch.delete(id);
      }
    }
    const roots = [...this.byId.values()].filter((e) => e.active && !e.parent && (e.group !== "agent" || (e.depth ?? 1) === 1));
    this.count = roots.length;
    this.waiting = roots.some((e) => e.request);
    this.sections = groups
      .map((group) => {
        const rows = roots.filter((e) => e.group === group);
        const start = (/** @type {any} */ e) => Date.parse(e.started_at) || 0;
        rows.sort((a, b) => Number(!!b.request) - Number(!!a.request) || start(b) - start(a));
        return { group, rows };
      })
      .filter((s) => s.rows.length);
  }

  /** @param {string} id */
  *lineage(id) {
    const seen = new Set();
    while (id && !seen.has(id)) {
      const entry = this.byId.get(id);
      if (!entry) break;
      seen.add(id);
      yield entry;
      id = entry.parent;
    }
  }

  /** @param {any} turn */
  wake(turn) {
    const w = turn.wake;
    if (!w || !this.capabilities["session.background_wake@1"]) return;
    const source = this.byId.get(w.agent ?? w.task);
    const event = this.items.find((/** @type {any} */ x) => x.turn === turn.id && (w.event ? x.id === w.event : x.body.type === "background_event"));
    if (!source) return { text: event?.body.text ?? event?.fallback };
    const key =
      source.group === "agent"
        ? source.failed
          ? "agentFailed"
          : "agentDone"
        : source.group === "monitor"
          ? "monitorEvent"
          : source.group === "schedule"
            ? "scheduleFired"
            : source.failed
              ? "taskFailed"
              : "taskEnded";
    return { source, key };
  }

  /** @param {any} e */
  canStop(e) {
    const cap = this.capabilities["session.background_stop@1"];
    const agent = e?.group === "agent";
    return !!(!this.readOnly && e?.active && cap?.per_task?.includes(agent ? "subagent" : e.kind) && (agent ? e.status === "running" && (!e.tracked || e.stoppable) : e.stoppable));
  }

  get shells() {
    if (this.readOnly || !this.capabilities["session.background_stop@1"]?.stop_all) return [];
    return [...this.byId.values()].filter((e) => e.active && e.kind === "shell" && e.status === "running");
  }

  /** @param {string | undefined} id @param {string} key */
  stop(id, key) {
    if (id) {
      if (!this.canStop(this.byId.get(id)) || this.stops.has(id) || this.batch.has(id)) return;
      this.stops.add(id);
    } else {
      if (this.batch.size || this.shells.some((e) => this.stops.has(e.id)) || !this.shells.some((e) => !e.parent)) return;
      for (const shell of this.shells) this.batch.add(shell.id);
    }
    this.errors.delete(id);
    return { action: "session/background_stop", session: this.session, ...(id ? { task: id } : { all: true }), idempotency_key: key };
  }

  /** @param {any} e */
  composer(e) {
    const cap = this.capabilities["session.agent_message@1"];
    if (this.readOnly || !cap || !e?.indexed) return;
    return e.status === "running" ? cap.while_running : "direct";
  }

  /** @param {string} agent @param {string} text @param {string} key */
  message(agent, text, key) {
    const mode = this.composer(this.byId.get(agent));
    if (!mode || mode === "reject" || !text.trim()) return;
    this.messages.set(key, { agent, text, queued: mode === "queue" });
    return { action: "session/agent_message", session: this.session, agent, text, idempotency_key: key };
  }
}

/** Only the previews simulate hub events and local notifications. */
export class SessionWork extends BackgroundIndex {
  /** @param {any} source @param {string} fallbackName */
  constructor(source, fallbackName) {
    const sample = structuredClone(source);
    super(sample, fallbackName);
    this.sample = sample;
    this.answered = new Set();
    /** @type {any} */
    this.response = null;
    this.seen = new Set();
    this.initialNotices = this.notices();
  }

  get isSubmitting() {
    return this.pending?.state === "resolving" || (!!this.response && !this.response.error);
  }

  /** @param {any[]} interactions */
  unanswered(interactions) {
    return interactions.filter((r) => !this.answered.has(requestKey(r)));
  }

  /** Keep the exact request until the hub replies or the card changes. @param {any} answer @param {string} key */
  respond(answer, key) {
    const r = this.pending;
    if (this.isSubmitting || !r?.answerable.includes("client")) return;
    const params = answer ? { session: this.session, interaction: r.id, occurrence: r.occurrence, idempotency_key: key, ...answer } : this.response?.params;
    if (!params) return;
    this.response = { params };
    return params;
  }

  /** @param {any} event */
  settleAnswer(event) {
    if (!this.response || this.response.params.idempotency_key !== event.key || this.response.error) return;
    if (event.error) {
      this.response.error = event.error;
      return;
    }
    this.answered.add(requestKey(this.pending));
    this.response = null;
    this.interactions = this.unanswered(this.interactions);
    this.state = { ...this.state, activity: this.pending ? "waiting" : "working", waiting_on: this.pending?.kind };
  }

  notices() {
    const events = [];
    for (const e of this.byId.values()) {
      const key = JSON.stringify(["error", e.id, e.started_at]);
      if (!e.failed || this.seen.has(key)) continue;
      this.seen.add(key);
      events.push({ category: "error", item: e.id, label: e.displayName });
    }
    const r = this.pending;
    const key = JSON.stringify(["needs_you", r?.id, r?.occurrence]);
    if (r && !this.seen.has(key)) {
      this.seen.add(key);
      events.push({ category: "needs_you", item: r.subagent?.id, label: r.prompt });
    }
    return events;
  }

  /** Apply a mock hub event. A stop receipt cannot override a result already seen in the index.
   * @param {any} event */
  receive(event) {
    if (event.type === "answer") {
      this.settleAnswer(event);
    } else if (event.type === "delivery") {
      const m = this.messages.get(event.key);
      if (m && m.agent === event.agent) Object.assign(m, { queued: false, error: event.error });
    } else if (event.type === "snapshot") {
      this.state = retainMissing(event.state, this.state.background);
      if (event.interactions) {
        this.interactions = this.unanswered(event.interactions);
        const sent = this.response?.params;
        if (sent && (sent.interaction !== this.pending?.id || sent.occurrence !== this.pending?.occurrence || !this.pending?.answerable.includes("client"))) this.response = null;
      }
      this.sample.tails = event.tails ?? this.sample.tails;
      this.sample.events = event.events ?? this.sample.events;
      if (event.turns) this.sample.turns = event.turns;
      if (event.items) {
        const prior = new Set(this.items.map((/** @type {any} */ i) => i.id));
        this.items = event.items;
        for (const item of this.items) {
          if (item.body.type !== "user_message" || !item.parent || prior.has(item.id)) continue;
          const agent = this.calls.get(item.parent);
          for (const [key, m] of this.messages) {
            if (m.agent !== agent || m.text !== item.body.text || m.error) continue;
            this.messages.delete(key);
            break;
          }
        }
      }
    } else if (event.type === "stop") {
      const ids = event.all ? this.batch : new Set([event.id]);
      if (event.error) {
        this.errors.set(event.id, event.error);
        if (event.all) this.batch.clear();
        else this.stops.delete(event.id);
      } else if (event.status) {
        const bg = this.state.background;
        for (const id of ids) {
          if (!this.byId.get(id)?.active) continue;
          const agent = this.state.subagents?.find((/** @type {any} */ a) => a.id === id);
          const task = bg?.tasks?.find((/** @type {any} */ t) => t.id === id);
          const result = { status: event.status, ended_at: this.sample.now };
          if (agent) Object.assign(agent, result);
          if (task) {
            bg.tasks = bg.tasks.filter((/** @type {any} */ t) => t !== task);
            bg.ended = [{ ...task, ...result, stoppable: false }, ...(bg.ended ?? [])].slice(0, HISTORY);
          }
        }
      }
    }
    this.index();
    return this.notices();
  }
}
