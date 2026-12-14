import { useMemo } from "react";
import { makeT, STRINGS, type Translate } from "./shared";
import { useStore } from "./store";

export function useT(): Translate {
  const lang = useStore((s) => s.lang);
  return useMemo(() => makeT(STRINGS[lang]), [lang]);
}
