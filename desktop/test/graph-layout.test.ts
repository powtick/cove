import { describe, expect, test } from "bun:test";
import { type Dot, layoutGraph, namesAbove } from "../src/renderer/src/topics/graph-layout";

const dot = (id: string, tree: string, parent?: string): Dot => ({ id, tree, parent, radius: parent ? 13 : 20, width: 120, height: 22 });

/** A topic with `kids` sessions sent out by its main one, each of which sent out `grandkids`. */
const tree = (name: string, kids: number, grandkids = 0): Dot[] => [
  dot(name, name),
  ...Array.from({ length: kids }, (_, k) => [dot(`${name}${k}`, name, name), ...Array.from({ length: grandkids }, (_, g) => dot(`${name}${k}.${g}`, name, `${name}${k}`))]).flat(),
];

function boxes(dots: readonly Dot[], aspect: number) {
  const { at, above, bounds } = layoutGraph(dots, aspect);
  return {
    bounds,
    boxes: dots.map((d) => {
      const p = at.get(d.id);
      if (!p) throw new Error(`${d.id} has no place`);
      const half = Math.max(d.width / 2, d.radius);
      return { d, left: p.x - half, right: p.x + half, top: p.y - d.radius - (above.has(d.id) ? d.height : 0), bottom: p.y + d.radius + (above.has(d.id) ? 0 : d.height) };
    }),
  };
}

describe("the relation graph's layout", () => {
  test("no dot or name lies on another, in one tree or between trees, and all are inside the bounds", () => {
    const dots = [...tree("a", 7, 2), ...tree("b", 3), ...tree("c", 1), ...tree("d", 0), ...tree("e", 12)];
    const { boxes: all, bounds } = boxes(dots, 1.5);
    for (const [i, a] of all.entries()) {
      expect(a.left).toBeGreaterThanOrEqual(bounds.left);
      expect(a.bottom).toBeLessThanOrEqual(bounds.bottom);
      for (const b of all.slice(i + 1)) {
        const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
        expect({ a: a.d.id, b: b.d.id, apart }).toEqual({ a: a.d.id, b: b.d.id, apart: true });
      }
    }
  });

  test("the same sessions are always drawn the same", () => {
    const dots = [...tree("a", 5, 1), ...tree("b", 2)];
    expect([...layoutGraph(dots, 1.5).at]).toEqual([...layoutGraph(dots, 1.5).at]);
  });

  test("a wide window gets a wide graph, a tall one a tall graph", () => {
    const dots = Array.from({ length: 12 }, (_, i) => tree(`t${i}`, 2)).flat();
    const shape = (aspect: number) => {
      const { bounds } = layoutGraph(dots, aspect);
      return (bounds.right - bounds.left) / (bounds.bottom - bounds.top);
    };
    expect(shape(2.5)).toBeGreaterThan(shape(0.5));
  });

  test("a name goes over its dot when the lines go down from it; a lone main session's stays under", () => {
    const dots = [dot("m", "m"), dot("up", "m", "m"), dot("down", "m", "m")];
    const at = new Map([
      ["m", { x: 0, y: 0 }],
      ["up", { x: 0, y: -100 }],
      ["down", { x: 10, y: 100 }],
    ]);
    expect([...namesAbove(dots, at)]).toEqual(["up"]);
    expect([...namesAbove([dot("alone", "x")], new Map([["alone", { x: 0, y: 0 }]]))]).toEqual([]);
  });

  test("a hundred topics are laid out within the time a test has", () => {
    const dots = Array.from({ length: 100 }, (_, i) => tree(`t${i}-`, 6)).flat();
    expect(layoutGraph(dots, 1.6).at.size).toBe(dots.length);
  });
});
