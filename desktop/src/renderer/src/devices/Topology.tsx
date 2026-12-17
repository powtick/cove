import { Plus } from "lucide-react";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { BREAKPOINT, type connectionsOf, type RoleCard, SIZE } from "../shared";
import { type Drawer, useStore } from "../store";
import { Button } from "../ui/Form";
import { Card } from "./Cards";

/*
 * A domain's graph (modules §4): nodes | the hub | clients, each card wired to the hub with a thin
 * `lineStrong` line that never crosses a card. The sizes step down with the canvas's width (not the
 * window's, the drawer takes its share): the `topology-*` tokens and breakpoints. Narrower than
 * `topology-s` the hub stands above the two columns. The wires are measured from the cards as laid out,
 * so they follow the text size and the canvas.
 */

type Graph = ReturnType<typeof connectionsOf>;
type Tier = "l" | "m" | "s" | "stack";

const WIDTHS: Record<Tier, { node: string; client: string; hub: string; gap: string }> = {
  l: { node: "w-topology-card", client: "w-topology-card", hub: "w-topology-hub", gap: "gap-x-topology-wire" },
  m: { node: "w-topology-card-m", client: "w-topology-card-m", hub: "w-topology-hub-m", gap: "gap-x-topology-wire-m" },
  s: { node: "w-topology-node-s", client: "w-topology-client-s", hub: "w-topology-hub-s", gap: "gap-x-topology-wire-s" },
  stack: { node: "w-full", client: "w-full", hub: "w-topology-hub-s", gap: "gap-x-topology-wire-s" },
};

export function tierOf(width: number): Tier {
  if (width >= BREAKPOINT["topology-l"]) return "l";
  if (width >= BREAKPOINT["topology-m"]) return "m";
  return width >= BREAKPOINT["topology-s"] ? "s" : "stack";
}

/** How far a wire's elbow bends in the stood-up graph. */
const ELBOW = 8;

type Wire = { id: string; d: string; dashed: boolean };

/** Side by side: out of the card's inner edge, curving into the hub's. */
function sideWire(card: DOMRect, hub: DOMRect, box: DOMRect): string {
  const y = card.top + card.height / 2 - box.top;
  const middle = hub.top + hub.height / 2 - box.top;
  const fromLeft = card.right <= hub.left;
  const x1 = (fromLeft ? card.right : hub.right) - box.left;
  const x2 = (fromLeft ? hub.left : card.left) - box.left;
  const y1 = fromLeft ? y : middle;
  const y2 = fromLeft ? middle : y;
  const mid = (x2 - x1) / 2;
  return `M${x1} ${y1} C${x1 + mid} ${y1} ${x2 - mid} ${y2} ${x2} ${y2}`;
}

/** Stood up: down from the hub, along to the column's spine on its left, down it, and an elbow into the card; `from` starts it lower, at the bus or a height on the spine. */
function stackWire(card: DOMRect, hub: DOMRect, box: DOMRect, from?: number | "bus"): string {
  const y = card.top + card.height / 2 - box.top;
  const x = card.left - box.left - SIZE.spine / 2;
  const tail = `V${y - ELBOW} Q${x} ${y} ${x + ELBOW} ${y} H${card.left - box.left}`;
  if (typeof from === "number") return `M${x} ${from} ${tail}`;
  const hubX = hub.left + hub.width / 2 - box.left;
  const bus = hub.bottom - box.top + SIZE.spine / 2;
  const head = from === "bus" ? `M${hubX} ${bus}` : `M${hubX} ${hub.bottom - box.top} V${bus}`;
  return `${head} H${x} ${tail}`;
}

type Measured = { id: string; rect: DOMRect; col: string | undefined; dashed: boolean };

/**
 * Stood up, the wires share the hub's stub and their column's spine, and the strokes are translucent: a
 * dashed wire starts below the live ones it would run over, so a live stretch stays solid.
 */
function dashedFrom(wire: Measured, all: readonly Measured[], box: DOMRect): number | "bus" | undefined {
  const live = all.filter((o) => !o.dashed);
  if (live.length === 0) return undefined;
  const elbow = (r: DOMRect) => r.top + r.height / 2 - box.top - ELBOW;
  const column = live.filter((o) => o.col === wire.col);
  if (column.some((o) => o.rect.top > wire.rect.top)) return elbow(wire.rect);
  return column.length ? Math.max(...column.map((o) => elbow(o.rect))) : "bus";
}

/** The arrow keys walk the cards: up and down in a column (stopping at its ends), left and right to the next column with cards. */
function walk(e: KeyboardEvent<HTMLElement>) {
  const from = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-card]") : null;
  if (!from || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
  const cards = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-card]")];
  const columns = [0, 1, 2].map((c) => cards.filter((x) => x.dataset.col === String(c)));
  const col = Number(from.dataset.col);
  const idx = columns[col]?.indexOf(from) ?? 0;
  let next: HTMLElement | undefined;
  if (e.key === "ArrowUp") next = columns[col]?.[Math.max(0, idx - 1)];
  else if (e.key === "ArrowDown") next = columns[col]?.[Math.min((columns[col]?.length ?? 1) - 1, idx + 1)];
  else {
    const step = e.key === "ArrowLeft" ? -1 : 1;
    for (let c = col + step; c >= 0 && c <= 2 && !next; c += step) {
      const list = columns[c] ?? [];
      next = list[Math.min(idx, list.length - 1)];
    }
  }
  e.preventDefault();
  next?.focus();
}

export function Topology({ domain, graph, out, width }: { domain: string; graph: Graph; out: boolean; width: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [wires, setWires] = useState<Wire[]>([]);
  const [lit, setLit] = useState<string | null>(null);
  const drawer = useStore((s) => s.drawer);
  const openDrawer = useStore((s) => s.openDrawer);
  const tier = tierOf(width);
  const size = WIDTHS[tier];
  const { hub, nodes, clients } = graph;
  const shape = `${tier}|${[...nodes, ...clients].map((c) => `${c.role}:${c.device.id}:${c.status}`).join(",")}|${out}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `shape` is what moves the cards; the wires are measured from them.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const center = el.querySelector<HTMLElement>("[data-card^='hub:']")?.getBoundingClientRect();
      if (!center) return setWires([]);
      const all: Measured[] = [...el.querySelectorAll<HTMLElement>("[data-card]:not([data-role='hub'])")].map((card) => ({
        id: card.dataset.card ?? "",
        rect: card.getBoundingClientRect(),
        col: card.dataset.col,
        dashed: out || card.dataset.status === "offline",
      }));
      setWires(
        all.map((w) => ({
          id: w.id,
          dashed: w.dashed,
          d: tier === "stack" ? stackWire(w.rect, center, box, w.dashed ? dashedFrom(w, all, box) : undefined) : sideWire(w.rect, center, box),
        })),
      );
    };
    measure();
    // The cards too: one that wraps (a long name, a new agent mark) moves the others' middles without resizing the graph.
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const card of el.querySelectorAll("[data-card]")) observer.observe(card);
    return () => observer.disconnect();
  }, [shape]);

  const selectedKey = drawer?.kind === "card" ? `${drawer.role}:${drawer.id}` : null;
  const card = (c: RoleCard, i: number) => (
    <Card
      key={`${c.role}:${c.device.id}`}
      domain={domain}
      card={c}
      out={out}
      index={i}
      width={c.role === "hub" ? size.hub : c.role === "node" ? size.node : size.client}
      selected={selectedKey === `${c.role}:${c.device.id}`}
      lit={lit === c.device.id}
      onLit={setLit}
      onOpen={() => openDrawer({ kind: "card", role: c.role, id: c.device.id }, domain)}
    />
  );
  const center = hub ? card(hub, 0) : null;
  const column = (role: "node" | "client", list: readonly RoleCard[]) => (
    <div data-column={role} className={`flex min-w-0 flex-col gap-1 ${tier === "stack" ? "flex-1 pl-spine" : ""}`}>
      <ColumnHead domain={domain} role={role} n={list.length} out={out} width={tier === "stack" ? "w-full" : role === "node" ? size.node : size.client} />
      {list.map(card)}
    </div>
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys reach the cards inside, each its own button
    <div ref={ref} data-topology={domain} data-tier={tier} onKeyDown={walk} className="relative flex flex-col gap-2">
      <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
        {wires.map((w) => (
          <path
            key={w.id}
            data-wire={w.id}
            data-dashed={w.dashed ? "true" : "false"}
            d={w.d}
            fill="none"
            strokeWidth={1}
            strokeDasharray={w.dashed ? "3 4" : undefined}
            className="stroke-line-strong"
          />
        ))}
      </svg>
      {tier === "stack" ? (
        <>
          <div className="flex justify-center">{center}</div>
          <div className={`flex items-start ${size.gap}`}>
            {column("node", nodes)}
            {column("client", clients)}
          </div>
        </>
      ) : (
        <div className={`flex items-center ${size.gap}`}>
          {column("node", nodes)}
          <div className="flex flex-col pt-hit">{center}</div>
          {column("client", clients)}
        </div>
      )}
    </div>
  );
}

/** A column's head: “Node 3” and ＋ Add (“Client 2” and + Pair); not while the hub is out of reach. */
function ColumnHead({ domain, role, n, out, width }: { domain: string; role: "node" | "client"; n: number; out: boolean; width: string }) {
  const t = useT();
  const openDrawer = useStore((s) => s.openDrawer);
  return (
    <div className={`flex min-h-hit flex-wrap items-center justify-between gap-x-tight pl-1 narrow:pl-tight ${width}`}>
      <h3 className="m-0 min-w-0 text-small font-semibold text-text2">
        {t(role === "node" ? "devices.nodes" : "devices.clients")} <span className="text-text3 tabular-nums">{n}</span>
      </h3>
      <span data-column-add={role} className="contents narrow:[&>button]:px-1">
        <Button tone="ghost" icon={Plus} disabled={out} onClick={() => openDrawer({ kind: role === "node" ? "addNode" : "pairClient" } satisfies Drawer, domain)}>
          {t(role === "node" ? "devices.add" : "devices.pair")}
        </Button>
      </span>
    </div>
  );
}
