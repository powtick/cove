import { useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";

type Read<T> = () => Promise<T>;

/** An in-memory read scoped to one drawer or menu. Keep the last screen while refreshing, never across targets. */
export function useServiceRead<T>(key: string, read: Read<T> | undefined) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; read: Read<T>; revision: number; value: T | undefined; failed: boolean }>();
  useEffect(() => {
    if (!read) return;
    let current = true;
    const load = async () => {
      // Effects can be replaced in the same commit, before any request needs to leave the renderer.
      await Promise.resolve();
      if (!current) return;
      try {
        const value = await read();
        if (current) setResult({ key, read, revision, value, failed: false });
      } catch {
        if (current) setResult((old) => ({ key, read, revision, value: old?.key === key ? old.value : undefined, failed: true }));
      }
    };
    runDetached("models.read", load());
    return () => {
      current = false;
    };
  }, [read, revision, key]);
  const shown = result?.key === key ? result : undefined;
  const settled = shown && shown.read === read && shown.revision === revision;
  return {
    value: shown?.value,
    ready: !!settled && !shown.failed,
    retry: settled && shown.failed ? () => setRevision((n) => n + 1) : undefined,
  };
}
