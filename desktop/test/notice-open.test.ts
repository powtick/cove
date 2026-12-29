import { beforeEach, describe, expect, test } from "bun:test";
import { openNotice, takeNoticePanel, useNoticeCard } from "../src/renderer/src/data/notice-open";
import { useOpsState } from "../src/renderer/src/data/ops-state";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { scoped } from "../src/renderer/src/data/view";
import { backgroundFixture, context } from "./background-fixture";

describe("a clicked system notification (components §13)", () => {
  beforeEach(() => {
    useOpsState.getState().reset();
    useNoticeCard.setState({ card: null, panel: null });
  });

  test("opens its session in its own domain once the window knows it, and remembers the card it is about", () => {
    openNotice({ hub_id: "hub-b", session: "s1", interaction: "card-7" });
    expect(useOpsState.getState().pendingOpen).toEqual({ id: scoped("hub-b", "s1"), face: "chat", called: true });
    expect(useNoticeCard.getState().card).toEqual({ session: scoped("hub-b", "s1"), interaction: "card-7" });
  });

  test("only a matching session consumes the click, after its timeline arrives, by exact outer id", async () => {
    const snap = (await backgroundFixture()).snapshot();
    const timeline = timelineOf(snap, context);
    const target = { hub_id: context.hubId, session: snap.session.id };
    const session = scoped(target.hub_id, target.session);
    openNotice({ ...target, root_agent: "review" });
    expect(takeNoticePanel(scoped("other", target.session), timeline)).toBeUndefined();
    expect(takeNoticePanel(session, undefined)).toBeUndefined();
    expect(takeNoticePanel(session, timeline)).toBe("review");
    expect(takeNoticePanel(session, timeline)).toBeUndefined();
    for (const rootAgent of ["missing", "inner", "serve", timeline.work!.byId.get("review")!.displayName]) {
      openNotice({ ...target, root_agent: rootAgent });
      expect(takeNoticePanel(session, timeline)).toBeNull();
    }
    openNotice({ ...target, root_agent: "review" });
    openNotice(target);
    expect(takeNoticePanel(session, undefined)).toBeNull();
  });

  test("one about a finished turn has no card: an earlier click's card is let go", () => {
    openNotice({ hub_id: "hub-a", session: "s1", interaction: "card-7" });
    openNotice({ hub_id: "hub-a", session: "s2" });
    expect(useOpsState.getState().pendingOpen).toEqual({ id: scoped("hub-a", "s2"), face: "chat", called: true });
    expect(useNoticeCard.getState().card).toBeNull();
  });
});
