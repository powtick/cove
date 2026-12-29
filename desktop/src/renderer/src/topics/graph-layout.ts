// Where the relation graph draws its dots (topics §6). Pure. Each topic is a tree fanned out around its main session;
// the trees are set close to each other around the middle, the largest first.

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** A session in the graph: a disc of `radius`, and its name `width` by `height` under it, or over it. */
export interface Dot {
  readonly id: string;
  /** The topic whose tree it is in. */
  readonly tree: string;
  /** The dot its line goes to; the main session has none. */
  readonly parent?: string | undefined;
  readonly radius: number;
  readonly width: number;
  readonly height: number;
}

export interface GraphLayout {
  readonly at: ReadonlyMap<string, Point>;
  /** The dots whose name is over them, out of the way of their lines. */
  readonly above: ReadonlySet<string>;
  readonly bounds: Box;
}

/** Between two dots with their names, and between two trees. */
const GAP = 12;
const APART = 56;
/** How far a dot is from the one it hangs on: at least this, and further the more share its circle. */
const FIRST_RING = 134;
const RING = 114;
const ARC_EACH = 102;
/** The main session's name keeps this much of the circle under it free. */
const NAME_ARC = 1.9;
/** A tree with one line leans that way instead of standing straight up. */
const LEAN = -0.4;
/** Places looked at for a tree: this many steps to each side. */
const STEP = 24;
const REACH = 60;
const ROUNDS = 160;
/** What a place off the middle costs, against a larger whole. */
const OFF_MIDDLE = 0.4;

function grouped<K>(dots: readonly Dot[], key: (dot: Dot) => K): Map<K, Dot[]> {
  const out = new Map<K, Dot[]>();
  for (const dot of dots) out.set(key(dot), [...(out.get(key(dot)) ?? []), dot]);
  return out;
}

/** The same small turn for the same dot each time, so a tree does not look drawn with a ruler: -0.5 to 0.5. */
function lean(id: string): number {
  let sum = 7;
  for (const c of id) sum = (sum * 31 + (c.codePointAt(0) ?? 0)) >>> 0;
  return (sum % 1000) / 1000 - 0.5;
}

/** The room a dot at `at` takes with its name. */
function boxOf(dot: Dot, at: Point, above: boolean): Box {
  const half = Math.max(dot.width / 2, dot.radius) + GAP / 2;
  return {
    left: at.x - half,
    right: at.x + half,
    top: at.y - dot.radius - (above ? dot.height : 0) - GAP / 2,
    bottom: at.y + dot.radius + (above ? 0 : dot.height) + GAP / 2,
  };
}

const meet = (a: Box, b: Box, apart = 0): boolean => a.left < b.right + apart && b.left < a.right + apart && a.top < b.bottom + apart && b.top < a.bottom + apart;

const around = (boxes: readonly Box[]): Box => ({
  left: Math.min(...boxes.map((b) => b.left)),
  top: Math.min(...boxes.map((b) => b.top)),
  right: Math.max(...boxes.map((b) => b.right)),
  bottom: Math.max(...boxes.map((b) => b.bottom)),
});

/** The dots whose lines mostly go down from them: their names go over them. A main session's stays under it while it can. */
export function namesAbove(dots: readonly Dot[], at: ReadonlyMap<string, Point>): Set<string> {
  const pull = new Map(dots.map((dot) => [dot.id, dot.parent === undefined ? -0.6 : 0]));
  for (const dot of dots) {
    const [end, start] = [at.get(dot.id), dot.parent === undefined ? undefined : at.get(dot.parent)];
    if (!end || !start || dot.parent === undefined) continue;
    const down = (start.y - end.y) / (Math.hypot(start.x - end.x, start.y - end.y) || 1);
    pull.set(dot.id, (pull.get(dot.id) ?? 0) + down);
    pull.set(dot.parent, (pull.get(dot.parent) ?? 0) - down);
  }
  return new Set(dots.filter((dot) => dot.height > 0 && (pull.get(dot.id) ?? 0) > 0).map((dot) => dot.id));
}

/** One tree around its main session at 0, 0: everybody's share of the circle is as large as what hangs on it. */
function fan(dots: readonly Dot[], root: Dot): Map<string, { x: number; y: number }> {
  const kids = grouped(dots, (dot) => dot.parent);
  const weight = (dot: Dot): number =>
    Math.max(
      1,
      (kids.get(dot.id) ?? []).reduce((sum, kid) => sum + weight(kid), 0),
    );
  const at = new Map([[root.id, { x: 0, y: 0 }]]);
  const spread = (dot: Dot, start: number, arc: number) => {
    const under = kids.get(dot.id) ?? [];
    const total = under.reduce((sum, kid) => sum + weight(kid), 0);
    const center = at.get(dot.id) ?? { x: 0, y: 0 };
    const far = Math.max(dot === root ? FIRST_RING : RING, (total * ARC_EACH) / arc);
    let from = start;
    for (const kid of under) {
      const share = (arc * weight(kid)) / total;
      const angle = from + share / 2 + lean(kid.id) * 0.2;
      const reach = far * (1 + lean(`${kid.id}.`) * 0.15);
      at.set(kid.id, { x: center.x + Math.cos(angle) * reach * 1.12, y: center.y + Math.sin(angle) * reach * 0.94 });
      const next = Math.min(2.2, Math.max(0.9, share * 1.3));
      spread(kid, angle - next / 2, next);
      from += share;
    }
  };
  if ((kids.get(root.id) ?? []).length === 1) spread(root, LEAN - 0.5, 1);
  else spread(root, Math.PI / 2 + NAME_ARC / 2, Math.PI * 2 - NAME_ARC);
  return at;
}

/** How far two boxes that lie on each other have to go from each other, the shorter way; undefined when they do not. */
function overlap(a: Box, b: Box, from: Point, to: Point): Point | undefined {
  if (!meet(a, b)) return undefined;
  const across = Math.min(a.right, b.right) - Math.max(a.left, b.left) + 1;
  const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) + 1;
  return across < down ? { x: from.x <= to.x ? across : -across, y: 0 } : { x: 0, y: from.y <= to.y ? down : -down };
}

/** Moves dots that lie on each other apart, until none do; the main session stays where it is. */
function loosen(dots: readonly Dot[], root: Dot, at: Map<string, { x: number; y: number }>, above: ReadonlySet<string>): void {
  const pairs = dots.flatMap((one, i) => dots.slice(i + 1).map((other) => [one, other] as const));
  const part = ([one, other]: readonly [Dot, Dot]): boolean => {
    const [a, b] = [at.get(one.id), at.get(other.id)];
    const push = a && b && overlap(boxOf(one, a, above.has(one.id)), boxOf(other, b, above.has(other.id)), a, b);
    if (!push) return false;
    const mine = one === root ? 0 : other === root ? 1 : 0.5;
    a.x -= push.x * mine;
    a.y -= push.y * mine;
    b.x += push.x * (1 - mine);
    b.y += push.y * (1 - mine);
    return true;
  };
  for (let round = 0; round < ROUNDS; round++) {
    if (pairs.filter(part).length === 0) return;
  }
}

/** How far a place is from the middle, in a window `aspect` times as wide as it is high. */
const farOut = (p: Point, aspect: number): number => Math.hypot(p.x / aspect, p.y);

/** The places a tree can go, the nearest to the middle first. */
function places(aspect: number): Point[] {
  const out: Point[] = [];
  for (let y = -REACH; y <= REACH; y++) for (let x = -REACH; x <= REACH; x++) out.push({ x: x * STEP, y: y * STEP });
  return out.sort((a, b) => farOut(a, aspect) - farOut(b, aspect) || a.y - b.y || a.x - b.x);
}

/** Where the next tree goes: clear of the others, where the whole stays the largest in the window, near the middle. */
function spotFor(put: (p: Point) => Box, taken: readonly Box[], spots: readonly Point[], aspect: number): Point | undefined {
  let best: { readonly spot: Point; readonly cost: number } | undefined;
  for (const spot of spots) {
    const off = farOut(spot, aspect) * OFF_MIDDLE;
    if (best && off >= best.cost) break;
    const box = put(spot);
    if (taken.some((other) => meet(box, other, APART))) continue;
    const all = around([...taken, box]);
    const cost = Math.max((all.right - all.left) / aspect, all.bottom - all.top) + off;
    if (!best || cost < best.cost) best = { spot, cost };
  }
  return best?.spot;
}

export function layoutGraph(dots: readonly Dot[], aspect: number): GraphLayout {
  const at = new Map<string, Point>();
  const above = new Set<string>();
  const taken: Box[] = [];
  const spots = places(aspect);
  const trees = [...grouped(dots, (dot) => dot.tree).values()].sort((a, b) => b.length - a.length);
  for (const tree of trees) {
    const root = tree.find((dot) => dot.parent === undefined);
    if (!root) continue;
    const spread = fan(tree, root);
    const over = namesAbove(tree, spread);
    loosen(tree, root, spread, over);
    const own = around(tree.map((dot) => boxOf(dot, spread.get(dot.id) ?? { x: 0, y: 0 }, over.has(dot.id))));
    const center = { x: (own.left + own.right) / 2, y: (own.top + own.bottom) / 2 };
    const put = (p: Point): Box => ({ left: own.left - center.x + p.x, right: own.right - center.x + p.x, top: own.top - center.y + p.y, bottom: own.bottom - center.y + p.y });
    const spot = spotFor(put, taken, spots, aspect) ?? { x: 0, y: around(taken).bottom + APART + (own.bottom - own.top) / 2 };
    taken.push(put(spot));
    for (const [id, p] of spread) at.set(id, { x: p.x - center.x + spot.x, y: p.y - center.y + spot.y });
    for (const id of over) above.add(id);
  }
  return { at, above, bounds: taken.length > 0 ? around(taken) : { left: 0, top: 0, right: 0, bottom: 0 } };
}
