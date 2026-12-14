import { useLayoutEffect, useRef } from "react";

const places = new Map<string, number>();
/** Follow new output only if the reader was already at the end. Keep agent positions across panel switches. */
export function useTail<T extends HTMLElement>(key?: string, follow?: (atEnd: boolean) => void, prepended = 0) {
  const ref = useRef<T>(null);
  const more = useRef({ count: 0, height: 0 });
  const position = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (prepended > more.current.count) {
      const delta = node.scrollHeight - more.current.height;
      node.scrollTop = Math.max(0, delta + node.scrollTop - Math.max(0, node.clientHeight - more.current.height));
      position.current = node.scrollTop + node.clientHeight >= node.scrollHeight - 1 ? undefined : node.scrollTop;
      follow?.(position.current === undefined);
    }
    more.current = { count: prepended, height: node.scrollHeight };
  });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const initial = key ? places.get(key) : undefined;
    position.current = initial;
    const restore = () => {
      node.scrollTop = position.current ?? node.scrollHeight;
    };
    const remember = () => {
      if (!node.clientHeight) return;
      const top = node.scrollTop + node.clientHeight >= node.scrollHeight - 1 ? undefined : node.scrollTop;
      const changed = (position.current === undefined) !== (top === undefined);
      position.current = top;
      if (changed) follow?.(top === undefined);
      if (!key) return;
      if (top === undefined) places.delete(key);
      else places.set(key, top);
    };
    restore();
    node.addEventListener("scroll", remember);
    const observer = new ResizeObserver(restore);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => {
      if (key) remember();
      observer.disconnect();
      node.removeEventListener("scroll", remember);
    };
  }, [key, follow]);
  return ref;
}
