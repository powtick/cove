import { Maximize, Minus, Plus } from "lucide-react";
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { wantTopicMembers } from "../data/topic-members";
import { TitleBar } from "../detail/Detail";
import { useT } from "../i18n";
import { AgentMark, StatusMark } from "../marks/AgentMark";
import { useLightsOverMain } from "../nav/lights";
import { topicPanes } from "../panes";
import { type Attention, DELAY, dispatchTree, type Session, type SessionNode, type Snapshot, sessionTitle, type Topic, type TopicNode, type Translate } from "../shared";
import { useStore } from "../store";
import { HoverHint } from "../ui/Hint";
import { IconButton } from "../ui/IconButton";
import { useSpinSync } from "../ui/spinSync";
import type { Dot } from "./graph-layout";
import { GraphStage } from "./graph-stage";
import { useTopics } from "./use-topics";

/** The discs, and what a name may take: two lines of it at most. */
const RADIUS = { main: 20, other: 13, closed: 4 };
const NAME = { width: 140, line: 19, gap: 3, main: 14, other: 13 };
const ZOOM_BY = 1.3;
const STATES = ["needs_you", "error", "working", "done"] as const satisfies readonly Attention[];

/** A session in the graph. `topic`: it is this topic's main one. */
interface Drawn extends Dot {
  readonly session: Session;
  readonly node: SessionNode;
  readonly open: boolean;
  readonly topic?: Topic | undefined;
  readonly name: string;
}

/**
 * The relation graph (topics §6): the sessions of every topic that goes on, each with a line to the one that sent it
 * out. The main one has a ground and its topic's name, and pressing it goes there; any other opens next to the graph. The
 * counts at the top leave only one state bright, and bring in the closed ones.
 */
export function Graph() {
  const t = useT();
  const { going } = useTopics();
  const snap = useStore((s) => s.snap);
  const [withClosed, setWithClosed] = useState(false);
  const [only, setOnly] = useState<Attention | null>(null);
  const [under, setUnder] = useState<string | null>(null);
  const dots = useMemo(() => going.flatMap((topic) => drawn(snap, topic, withClosed, t)), [going, snap, withClosed, t]);
  const closed = going.reduce((n, topic) => n + topic.closed, 0);
  const beside = useStore((s) => topicPanes(s).beside?.id);
  const lit = useMemo(() => (under === null ? null : lineOf(dots, under)), [dots, under]);
  const lights = useLightsOverMain();
  const { host, world, stage } = useStage(dots, beside);

  useEffect(() => {
    if (withClosed) wantTopicMembers(going.map((topic) => topic.id));
  }, [withClosed, going]);

  const dim = (dot: Drawn) => (only ? dot.node.attention !== only : lit !== null && !lit.has(dot.id));
  return (
    <main ref={host} aria-label={t("topics.graph")} className="graph" onPointerDown={(e) => stage.current?.press(e.nativeEvent)}>
      <div className="absolute inset-x-0 top-0">
        <TitleBar />
      </div>
      <div ref={world} className="graph-world">
        <svg className="graph-lines" aria-hidden="true">
          {dots.map((dot) => dot.parent !== undefined && <line key={dot.id} data-line={dot.id} data-dim={dim(dot) ? "" : undefined} data-lit={lit?.has(dot.id) && !only ? "" : undefined} />)}
        </svg>
        {dots.map((dot) => (
          <GraphDot key={dot.id} dot={dot} dim={dim(dot)} selected={dot.id === beside} onPress={(e) => stage.current?.press(e, dot.id)} onUnder={setUnder} />
        ))}
      </div>
      <div role="toolbar" aria-label={t("topics.states")} data-lights={lights ? "" : undefined} className="graph-states" onPointerDown={(e) => e.stopPropagation()}>
        {STATES.map((state) => {
          const n = dots.filter((dot) => dot.node.attention === state && !dot.node.offline).length;
          return (
            n > 0 && (
              <button key={state} type="button" aria-pressed={only === state} onClick={() => setOnly(only === state ? null : state)}>
                <span className="graph-key">
                  <StatusMark attention={state} />
                </span>
                <span className="inline-block first-letter:uppercase">{t(`state.${state}`)}</span>
                <span className="tabular-nums">{n}</span>
              </button>
            )
          );
        })}
        {closed > 0 && (
          <button type="button" aria-pressed={withClosed} onClick={() => setWithClosed(!withClosed)}>
            <span className="graph-key">
              <span className="graph-closed" />
            </span>
            {t("topics.closed")}
            <span className="tabular-nums">{closed}</span>
          </button>
        )}
      </div>
      <div className="graph-zoom" onPointerDown={(e) => e.stopPropagation()}>
        <IconButton icon={Minus} label={t("topics.zoomOut")} onClick={() => stage.current?.zoom(1 / ZOOM_BY)} />
        <IconButton icon={Plus} label={t("topics.zoomIn")} onClick={() => stage.current?.zoom(ZOOM_BY)} />
        <IconButton icon={Maximize} label={t("topics.fit")} onClick={() => stage.current?.fit()} />
      </div>
    </main>
  );
}

/** The stage lives as long as the page: laid out again only when the dots, their names or their lines change. */
function useStage(dots: readonly Drawn[], beside: string | undefined) {
  const host = useRef<HTMLElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const stage = useRef<GraphStage>(null);
  const latest = useRef(dots);
  latest.current = dots;
  useLayoutEffect(() => {
    if (!host.current || !world.current) return;
    const made = new GraphStage(host.current, world.current);
    stage.current = made;
    return () => made.dispose();
  }, []);
  const drawing = dots.map((dot) => `${dot.id}<${dot.parent ?? ""}:${dot.radius}:${dot.name}`).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a session's news alone moves nothing.
  useLayoutEffect(() => stage.current?.lay(latest.current), [drawing]);
  useLayoutEffect(() => stage.current?.show(beside), [beside]);
  return { host, world, stage };
}

type State = Attention | "offline" | "closed";

const stateOf = (node: SessionNode, open: boolean): State => (!open ? "closed" : node.offline ? "offline" : node.attention);

/** A state in words; a session that is only there has none. */
function saidOf(state: State, t: Translate): string | null {
  if (state === "idle") return null;
  if (state === "closed") return t("topics.closed");
  return state === "offline" ? t("settings.offline") : t(`state.${state}`);
}

function GraphDot({ dot, dim, selected, onPress, onUnder }: { dot: Drawn; dim: boolean; selected: boolean; onPress: (e: PointerEvent) => void; onUnder: (id: string | null) => void }) {
  const t = useT();
  const { session, node, open, topic, name } = dot;
  const disc = useRef<HTMLSpanElement>(null);
  const machine = useStore((s) => s.snap.machines.find((m) => m.id === session.machine)?.name ?? session.machine);
  const state = stateOf(node, open);
  const ring = useSpinSync(state === "working");
  const { openTopic, openBeside } = useStore.getState();
  const label = topic ? t("topics.lead", { name }) : name;
  const said = saidOf(state, t);
  const hint = (
    <>
      <strong className="font-semibold text-text">{sessionTitle(session, t)}</strong>
      <span>{[machine, session.repo, session.branch].filter(Boolean).join(" · ")}</span>
      {said && <span>{said}</span>}
    </>
  );
  return (
    <div
      data-dot={dot.id}
      data-state={state}
      data-main={topic ? "" : undefined}
      data-dim={dim ? "" : undefined}
      data-on={selected ? "" : undefined}
      className="graph-dot"
      style={{ "--r": `${dot.radius}px` } as CSSProperties}
    >
      <HoverHint delay={DELAY.hint} hint={hint} anchor={disc} disabled={false}>
        <button
          type="button"
          aria-label={said ? t("nav.labelWith", { name: label, state: said }) : label}
          onPointerDown={(e) => {
            e.stopPropagation();
            onPress(e.nativeEvent);
          }}
          onPointerEnter={(e) => e.pointerType === "mouse" && onUnder(dot.id)}
          onPointerLeave={() => onUnder(null)}
          onFocus={(e) => e.currentTarget.matches(":focus-visible") && onUnder(dot.id)}
          onBlur={() => onUnder(null)}
          onClick={() => (topic ? openTopic(topic.id) : openBeside(session.id))}
        >
          <span ref={disc} className="graph-disc">
            {open && <AgentMark agent={session.agent} attention={!topic && (state === "idle" || state === "offline") ? "idle" : "done"} />}
            {state === "working" && <span ref={ring} className="graph-ring" />}
          </span>
          {open && <span className="graph-name">{name}</span>}
        </button>
      </HoverHint>
    </div>
  );
}

/** The sessions of a topic as dots, each after the one it hangs on: what nobody in the topic sent out hangs on the main one. */
function drawn(snap: Snapshot, topic: Topic, withClosed: boolean, t: Translate): Drawn[] {
  const { tree, closed } = dispatchTree(snap, topic);
  const walk = (nodes: readonly TopicNode[], parent: string | undefined): Drawn[] =>
    nodes.flatMap(({ node, open, main, kids }) => [dotOf(topic, node, open, main ? undefined : (parent ?? topic.main), t), ...walk(kids, node.session.id)]);
  const shown = walk(tree, undefined);
  if (!withClosed) return shown;
  const known = new Set([...shown.map((dot) => dot.id), ...closed.map((s) => s.id)]);
  const rest = closed.map((session) => dotOf(topic, { session, attention: "idle" }, false, session.by !== undefined && known.has(session.by) ? session.by : topic.main, t));
  return parentsFirst([...shown, ...rest]);
}

function parentsFirst(dots: readonly Drawn[]): Drawn[] {
  const out: Drawn[] = [];
  const done = new Set<string | undefined>([undefined]);
  for (let left = [...dots]; left.length > 0; ) {
    const next = left.filter((dot) => done.has(dot.parent));
    // Two that sent each other out hang on nothing that is drawn.
    if (next.length === 0) break;
    for (const dot of next) done.add(dot.id);
    out.push(...next);
    left = left.filter((dot) => !done.has(dot.id));
  }
  return out;
}

function dotOf(topic: Topic, node: SessionNode, open: boolean, parent: string | undefined, t: Translate): Drawn {
  const main = parent === undefined;
  const name = main ? topic.name : sessionTitle(node.session, t);
  const width = Math.min(NAME.width, widthOf(name, main ? NAME.main : NAME.other));
  const lines = Math.min(2, Math.ceil(widthOf(name, main ? NAME.main : NAME.other) / NAME.width));
  const named = open || main;
  return {
    id: node.session.id,
    tree: topic.id,
    parent,
    radius: main ? RADIUS.main : open ? RADIUS.other : RADIUS.closed,
    width: named ? width : 0,
    height: named ? NAME.gap + lines * NAME.line : 0,
    session: node.session,
    node,
    open: named,
    topic: main ? topic : undefined,
    name,
  };
}

/** About how wide a name is: Chinese characters are square, letters a little over half as wide. */
const widthOf = (text: string, size: number): number => [...text].reduce((sum, c) => sum + ((c.codePointAt(0) ?? 0) > 0x2e80 ? size : size * 0.56), 0);

/** A dot with everything it hangs on and everything that hangs on it. */
function lineOf(dots: readonly Drawn[], id: string): Set<string> {
  const byId = new Map(dots.map((dot) => [dot.id, dot]));
  const out = new Set<string>([id]);
  for (const dot of dots) if (dot.parent !== undefined && out.has(dot.parent)) out.add(dot.id);
  for (let at = byId.get(id)?.parent; at !== undefined && !out.has(at); at = byId.get(at)?.parent) out.add(at);
  return out;
}
