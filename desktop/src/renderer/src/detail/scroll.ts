// A sideways-scrolling box (a diff, a command's output) says when there is more to the right, so the
// edge can fade: CSS reads the attribute, this keeps it up to date.

/** Marks a sideways-scrolling box with data-more while some of it is hidden to the right. */
export function fadeWhileMore(el: HTMLElement | null) {
  if (!el) return;
  const update = () => el.toggleAttribute("data-more", el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  update();
  const watch = new ResizeObserver(update);
  watch.observe(el);
  el.addEventListener("scroll", update, { passive: true });
  return () => {
    watch.disconnect();
    el.removeEventListener("scroll", update);
  };
}

/**
 * Marks a vertical scroller's edges for the fades (app.css): `data-scrolled` once it has left its top,
 * `data-more-below` while there is more under its bottom edge. The conversation fades 24 at both, a list 16.
 */
export function edgeFades(el: HTMLElement | null) {
  if (!el) return;
  const update = () => {
    el.toggleAttribute("data-scrolled", el.scrollTop > 0);
    el.toggleAttribute("data-more-below", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  };
  update();
  const watch = new ResizeObserver(update);
  watch.observe(el);
  if (el.firstElementChild) watch.observe(el.firstElementChild);
  el.addEventListener("scroll", update, { passive: true });
  return () => {
    watch.disconnect();
    el.removeEventListener("scroll", update);
  };
}
