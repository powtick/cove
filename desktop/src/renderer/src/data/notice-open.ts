// A system notification clicked in the App (design/components.md §13; main/notices.ts shows them): its
// session opens, on its topic when it is in one, in its own domain, as soon as the window knows it (screens.ts). One about a card that has been
// settled since goes on to that card's receipt (SessionPage); one still waiting is in the bottom area anyway.

import { create } from "zustand";
import type { NoticeTarget } from "../../../shared/bridge";
import type { Work } from "../background/state";
import { useOpsState } from "./ops-state";
import { scoped } from "./view";

/** The card the last clicked notification is about, until its session's page has looked for its receipt. */
export const useNoticeCard = create<{
  readonly panel: { session: string; root: string | undefined } | null;
  readonly card: { readonly session: string; readonly interaction: string; readonly question?: boolean } | null;
}>()(() => ({ panel: null, card: null }));

/** Where in session `session` its page goes as it opens: to the background agent `root`, to the receipt of a card settled since. */
export const pointAt = (session: string, root: string | undefined, interaction: string | undefined, question = false) =>
  useNoticeCard.setState({ panel: { session, root }, card: interaction === undefined ? null : { session, interaction, ...(question && { question }) } });

export function openNotice(target: NoticeTarget): void {
  const session = scoped(target.hub_id, target.session);
  pointAt(session, target.root_agent, target.interaction);
  useOpsState.getState().expectCalled(session);
}

/** Consume once the matching subscription is here. A missing or stale id opens only the conversation. */
export function takeNoticePanel(session: string, timeline: { work?: Work | undefined } | undefined) {
  const { panel } = useNoticeCard.getState();
  if (!panel || panel.session !== session || (panel.root && !timeline)) return;
  useNoticeCard.setState({ panel: null });
  const entry = panel.root && timeline?.work?.byId.get(panel.root);
  return entry && entry.group === "agent" && !entry.parent && (entry.depth ?? 1) === 1 ? entry.id : null;
}
