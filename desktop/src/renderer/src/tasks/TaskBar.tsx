import { PageBar } from "../nav/PageBar";
import { useStore } from "../store";

/** The automations' page, right of their list. */
export const PAGE = "task-page flex h-full min-w-0 flex-1 flex-col bg-canvas";

/** The bar over the page: it moves the window, and in a single column leads back to the list. */
export function TaskBar() {
  const narrow = useStore((s) => s.tier === "narrow");
  return <PageBar back={narrow ? useStore.getState().back : undefined} />;
}
