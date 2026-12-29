// The relation graph on screen (topics §6): moves the dots React drew and the view over them, straight on their
// elements, many times a second. A dot dragged takes what hangs on it along; the background dragged, the wheel, a pinch
// and the buttons move the view, which fits the whole graph until one of them is used.

import { type Box, type Dot, type GraphLayout, layoutGraph, namesAbove, type Point } from "./graph-layout";

interface Body {
  x: number;
  y: number;
  /** Where it belongs: from the dot it hangs on, or, a main session, on the ground. */
  home: Point;
}

interface View extends Point {
  readonly k: number;
}

const ZOOM = { min: 0.25, max: 2 };
/** Under this zoom only the main sessions keep their names. */
const FAR = 0.56;
/** Kept free around the graph: the counts over it and the buttons under it. */
const MARGIN = { x: 36, y: 68 };
/** A press that moves less than this is a click. */
const SLOP = 4;
/** How fast a dot follows the one it hangs on, and how long the view takes to where a button sends it. */
const FOLLOW_MS = 50;
const GLIDE_MS = 200;
const CLOSE_ENOUGH = 0.3;

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export class GraphStage {
  private dots: readonly Dot[] = [];
  private bodies = new Map<string, Body>();
  private bounds: Box = { left: 0, top: 0, right: 0, bottom: 0 };
  /** The dots the user put somewhere else: they stay there when the graph changes. */
  private readonly put = new Map<string, Point>();
  private view: View = { x: 0, y: 0, k: 1 };
  /** Where the view is on its way to: a second press on a button goes on from there. */
  private bound: View = this.view;
  /** The user moved the view: it no longer follows the window's size. */
  private held = false;
  private dragged: string | undefined;
  private shown: string | undefined;
  private following = 0;
  private gliding = 0;
  private readonly size: ResizeObserver;

  constructor(
    private readonly host: HTMLElement,
    private readonly world: HTMLElement,
  ) {
    this.size = new ResizeObserver(() => this.settle());
    this.size.observe(host);
    host.addEventListener("wheel", this.wheel, { passive: false });
  }

  dispose(): void {
    this.size.disconnect();
    this.host.removeEventListener("wheel", this.wheel);
    cancelAnimationFrame(this.following);
    cancelAnimationFrame(this.gliding);
  }

  /** Other dots, or other lines between them, each after the one it hangs on. What is there goes over to its new place. */
  lay(dots: readonly Dot[]): void {
    const { at, bounds }: GraphLayout = layoutGraph(dots, this.host.clientWidth / Math.max(1, this.host.clientHeight));
    const before = this.bodies;
    this.dots = dots;
    this.bounds = bounds;
    this.bodies = new Map(
      dots.map((dot) => {
        const p = at.get(dot.id) ?? { x: 0, y: 0 };
        const from = dot.parent === undefined ? undefined : at.get(dot.parent);
        const home = this.put.get(dot.id) ?? { x: p.x - (from?.x ?? 0), y: p.y - (from?.y ?? 0) };
        const { x, y } = before.get(dot.id) ?? p;
        return [dot.id, { x, y, home }];
      }),
    );
    if (before.size === 0 || still()) this.arrive();
    this.draw();
    if (!this.held) this.look(this.whole());
    this.follow();
  }

  /** The dot whose session is next to the graph: kept in sight. */
  show(id: string | undefined): void {
    this.shown = id;
    this.settle();
  }

  fit(): void {
    this.held = false;
    this.glide(this.whole());
  }

  zoom(factor: number): void {
    this.held = true;
    this.glide(this.zoomed(this.bound, factor, { x: this.host.clientWidth / 2, y: this.host.clientHeight / 2 }));
  }

  /** The pointer went down on dot `id`, or on the background. */
  press(e: PointerEvent, id?: string): void {
    if (e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY };
    const view = this.view;
    const body = id === undefined ? undefined : this.bodies.get(id);
    const from = body && { x: body.x, y: body.y };
    let moving = false;
    const move = (to: PointerEvent) => {
      const by = { x: to.clientX - start.x, y: to.clientY - start.y };
      if (!moving && Math.hypot(by.x, by.y) < SLOP) return;
      moving = true;
      this.host.dataset.dragging = "";
      if (!body || !from) {
        this.held = true;
        this.look({ ...view, x: view.x + by.x, y: view.y + by.y });
        return;
      }
      this.dragged = id;
      body.x = from.x + by.x / this.view.k;
      body.y = from.y + by.y / this.view.k;
      this.draw();
      this.follow();
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (!moving) return;
      delete this.host.dataset.dragging;
      this.dragged = undefined;
      if (body && id !== undefined) this.drop(id, body);
      // The press was a drag, not a click on what it started on.
      const swallow = (click: MouseEvent) => {
        click.stopPropagation();
        click.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  private drop(id: string, body: Body): void {
    const parent = this.parentOf(id);
    body.home = { x: body.x - (parent?.x ?? 0), y: body.y - (parent?.y ?? 0) };
    this.put.set(id, body.home);
    this.draw();
  }

  private parentOf(id: string): Body | undefined {
    const parent = this.dots.find((dot) => dot.id === id)?.parent;
    return parent === undefined ? undefined : this.bodies.get(parent);
  }

  private goal(dot: Dot, body: Body): Point {
    const parent = dot.parent === undefined ? undefined : this.bodies.get(dot.parent);
    return { x: (parent?.x ?? 0) + body.home.x, y: (parent?.y ?? 0) + body.home.y };
  }

  /** Every dot in its place at once. Lines go from the main session out, so each parent is there first. */
  private arrive(): void {
    for (const dot of this.dots) {
      const body = this.bodies.get(dot.id);
      if (body && this.dragged !== dot.id) Object.assign(body, this.goal(dot, body));
    }
  }

  private follow(): void {
    if (this.following !== 0) return;
    // For whoever has to wait for it: the browser knows of no animation here.
    this.host.dataset.moving = "";
    let last = performance.now();
    const step = (now: number) => {
      const part = still() ? 1 : 1 - Math.exp(-(now - last) / FOLLOW_MS);
      last = now;
      const there = this.dots.map((dot) => this.approach(dot, part));
      const done = this.dragged === undefined && there.every(Boolean);
      this.draw();
      this.following = done ? 0 : requestAnimationFrame(step);
      if (done) delete this.host.dataset.moving;
    };
    this.following = requestAnimationFrame(step);
  }

  /** A dot goes this part of the way to its place; true once it is there. */
  private approach(dot: Dot, part: number): boolean {
    const body = this.bodies.get(dot.id);
    if (!body || dot.id === this.dragged) return true;
    const goal = this.goal(dot, body);
    const near = Math.abs(goal.x - body.x) + Math.abs(goal.y - body.y) < CLOSE_ENOUGH;
    body.x += (goal.x - body.x) * (near ? 1 : part);
    body.y += (goal.y - body.y) * (near ? 1 : part);
    return near;
  }

  private draw(): void {
    const above = namesAbove(this.dots, this.bodies);
    for (const el of this.world.querySelectorAll<HTMLElement>("[data-dot]")) {
      const id = el.dataset.dot ?? "";
      const body = this.bodies.get(id);
      if (!body) continue;
      el.style.transform = `translate(${body.x}px, ${body.y}px)`;
      el.toggleAttribute("data-above", above.has(id));
    }
    for (const line of this.world.querySelectorAll<SVGLineElement>("[data-line]")) {
      const id = line.dataset.line ?? "";
      const [end, start] = [this.bodies.get(id), this.parentOf(id)];
      if (!end || !start) continue;
      line.setAttribute("x1", String(start.x));
      line.setAttribute("y1", String(start.y));
      line.setAttribute("x2", String(end.x));
      line.setAttribute("y2", String(end.y));
    }
  }

  private look(view: View): void {
    cancelAnimationFrame(this.gliding);
    this.bound = view;
    this.set(view);
  }

  private set(view: View): void {
    this.view = view;
    this.world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
    this.world.style.setProperty("--k", String(view.k));
    this.world.toggleAttribute("data-far", view.k < FAR);
  }

  /** motion: Relation graph moving to where a button sends it */
  private glide(to: View): void {
    if (still()) return this.look(to);
    cancelAnimationFrame(this.gliding);
    this.bound = to;
    const from = this.view;
    const start = performance.now();
    const step = (now: number) => {
      const t = clamp((now - start) / GLIDE_MS, 0, 1);
      const part = 1 - (1 - t) ** 3;
      this.set({ x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part, k: from.k + (to.k - from.k) * part });
      if (t < 1) this.gliding = requestAnimationFrame(step);
    };
    this.gliding = requestAnimationFrame(step);
  }

  private whole(): View {
    const { left, top, right, bottom } = this.bounds;
    const { clientWidth: w, clientHeight: h } = this.host;
    const k = clamp(Math.min((w - MARGIN.x * 2) / (right - left || 1), (h - MARGIN.y * 2) / (bottom - top || 1), 1), ZOOM.min, ZOOM.max);
    return { k, x: w / 2 - ((left + right) / 2) * k, y: h / 2 - ((top + bottom) / 2) * k };
  }

  /** The window's size or the session next to the graph changed: all of it fits again, unless the user moved it; that session stays in sight. */
  private settle(): void {
    if (this.dots.length === 0) return;
    const view = this.held ? this.view : this.whole();
    const body = this.shown === undefined ? undefined : this.bodies.get(this.shown);
    if (!body) return this.look(view);
    const { clientWidth: w, clientHeight: h } = this.host;
    const [x, y] = [body.x * view.k + view.x, body.y * view.k + view.y];
    const inside = (at: number, room: number, margin: number) => clamp(at, Math.min(margin, room / 2), Math.max(room - margin, room / 2)) - at;
    this.look({ ...view, x: view.x + inside(x, w, MARGIN.x * 2), y: view.y + inside(y, h, MARGIN.y) });
  }

  private zoomed({ x, y, k }: View, factor: number, at: Point): View {
    const next = clamp(k * factor, ZOOM.min, ZOOM.max);
    return { k: next, x: at.x - ((at.x - x) * next) / k, y: at.y - ((at.y - y) * next) / k };
  }

  private readonly wheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.held = true;
    const box = this.host.getBoundingClientRect();
    // A pinch comes as a wheel with Ctrl held.
    if (e.ctrlKey || e.metaKey) this.look(this.zoomed(this.view, Math.exp(-e.deltaY * 0.01), { x: e.clientX - box.left, y: e.clientY - box.top }));
    else this.look({ ...this.view, x: this.view.x - e.deltaX, y: this.view.y - e.deltaY });
  };
}
