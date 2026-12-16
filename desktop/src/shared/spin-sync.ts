const SPIN_KEYFRAMES = "spin";

export interface SpinAnimationLike {
  startTime: number | object | null;
  readonly animationName?: string;
}

export interface AnimatableLike {
  getAnimations(): readonly SpinAnimationLike[];
}

export interface SpinEventLike {
  readonly animationName?: unknown;
  readonly target: unknown;
}

export interface SpinDocumentLike {
  addEventListener(type: "animationstart", listener: (event: SpinEventLike) => void, capture: boolean): void;
  removeEventListener(type: "animationstart", listener: (event: SpinEventLike) => void, capture: boolean): void;
  getAnimations(): readonly SpinAnimationLike[];
}

function isSpinAnim(anim: SpinAnimationLike): boolean {
  return anim.animationName === SPIN_KEYFRAMES;
}

function hasAnimations(target: unknown): target is AnimatableLike {
  return typeof target === "object" && target !== null && "getAnimations" in target && typeof target.getAnimations === "function";
}

/**
 * Anchor a CSS `spin` animation to the document timeline's zero epoch (`startTime = 0`), so every
 * running spinner in the window shares one phase without per-frame JavaScript.
 */
export function syncSpinAnimation(anim: SpinAnimationLike): void {
  if (!isSpinAnim(anim) || anim.startTime === 0) return;
  anim.startTime = 0;
}

/** Sync any running CSS `spin` animations on an element before its first painted frame. */
export function syncSpinElement(target: AnimatableLike | null): void {
  if (!target) return;
  for (const anim of target.getAnimations()) syncSpinAnimation(anim);
}

/**
 * Keep every CSS `spin` animation in the document locked to `startTime = 0`: covers newly mounted
 * rows, virtualized scroll remounts, attribute flips, hover unhides, and Reduce Motion toggling off.
 */
export function installSpinSync(doc: SpinDocumentLike): () => void {
  const onStart = (event: SpinEventLike) => {
    if (event.animationName !== SPIN_KEYFRAMES) return;
    if (hasAnimations(event.target)) syncSpinElement(event.target);
  };
  doc.addEventListener("animationstart", onStart, true);
  for (const anim of doc.getAnimations()) syncSpinAnimation(anim);
  return () => doc.removeEventListener("animationstart", onStart, true);
}
