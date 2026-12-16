import { describe, expect, test } from "bun:test";
import { installSpinSync, type SpinAnimationLike, type SpinDocumentLike, type SpinEventLike, syncSpinAnimation, syncSpinElement } from "../src/shared/spin-sync";

function makeAnim(name: string | undefined, startTime: number | null) {
  let writes = 0;
  let current: number | object | null = startTime;
  const anim: SpinAnimationLike = {
    ...(name !== undefined ? { animationName: name } : {}),
    get startTime() {
      return current;
    },
    set startTime(value) {
      writes += 1;
      current = value;
    },
  };
  return { anim, writes: () => writes };
}

describe("running spinner clock sync", () => {
  test("anchors only CSS spin animations to startTime = 0", () => {
    const spin = makeAnim("spin", 412.5);
    const synced = makeAnim("spin", 0);
    const shimmer = makeAnim("shimmer", 250);
    const transition = makeAnim(undefined, 100);

    for (const item of [spin, synced, shimmer, transition]) syncSpinAnimation(item.anim);

    expect(spin.anim.startTime).toBe(0);
    expect(spin.writes()).toBe(1);
    expect(synced.anim.startTime).toBe(0);
    expect(synced.writes()).toBe(0);
    expect(shimmer.anim.startTime).toBe(250);
    expect(transition.anim.startTime).toBe(100);
  });

  test("syncSpinElement updates every spin animation on an element and ignores null", () => {
    const first = makeAnim("spin", 910);
    const other = makeAnim("card-leave", 910);
    syncSpinElement(null);
    syncSpinElement({ getAnimations: () => [first.anim, other.anim] });
    expect(first.anim.startTime).toBe(0);
    expect(other.anim.startTime).toBe(910);
  });

  test("installSpinSync syncs existing animations, catches later animationstart events, and cleans up", () => {
    const existing = makeAnim("spin", 120);
    const added: { type: string; fn: (event: SpinEventLike) => void; capture: boolean }[] = [];
    const removed: { type: string; fn: (event: SpinEventLike) => void; capture: boolean }[] = [];
    const listeners: { fn: (event: SpinEventLike) => void; capture: boolean }[] = [];
    const doc: SpinDocumentLike = {
      addEventListener: (type, fn, capture) => {
        added.push({ type, fn, capture });
        listeners.push({ fn, capture });
      },
      removeEventListener: (type, fn, capture) => {
        removed.push({ type, fn, capture });
        const index = listeners.findIndex((entry) => entry.fn === fn && entry.capture === capture);
        if (index >= 0) listeners.splice(index, 1);
      },
      getAnimations: () => [existing.anim],
    };

    const stop = installSpinSync(doc);
    expect(existing.anim.startTime).toBe(0);
    expect(added).toHaveLength(1);
    expect(added[0]?.type).toBe("animationstart");
    expect(added[0]?.capture).toBe(true);

    const late = makeAnim("spin", 735);
    const ignored = makeAnim("shimmer", 735);
    let current = [late.anim, ignored.anim];
    const target = { getAnimations: () => current };
    const fire = (name: string) => {
      const event: SpinEventLike = { animationName: name, target };
      for (const entry of [...listeners]) entry.fn(event);
    };

    fire("shimmer");
    expect(late.anim.startTime).toBe(735);

    fire("spin");
    expect(late.anim.startTime).toBe(0);
    expect(ignored.anim.startTime).toBe(735);

    stop();
    expect(listeners).toHaveLength(0);
    expect(removed).toEqual(added);

    const afterStop = makeAnim("spin", 1024);
    current = [afterStop.anim];
    fire("spin");
    expect(afterStop.anim.startTime).toBe(1024);
  });
});
