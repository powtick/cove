import { create } from "zustand";
import icons from "../../../shared/notice-icons.json";
import { firstSentence, type NoticeStrings, pendingText } from "../../../shared/notice-text";
import { openBanner, useBanner, useSample } from "../background/sample";
import { useT } from "../i18n";
import { CoveLogo } from "../marks/CoveLogo";
import { parse, plainText } from "../md/dialect";
import { usePlatform } from "../platform";
import { errorSentence, LOGO, STRINGS, type Translate } from "../shared";
import { useStore } from "../store";
import { type Transcript, transcriptOf } from "../transcript";

/**
 * The desktop's system notification (components §13), drawn by the preview. In the app the main process
 * shows the hub's notifications itself (main/notices.ts); the dev server has no OS banner to show, so this
 * draws one where macOS puts it: the top right of the screen. Title “Session title · Device”, the body says what
 * is waited on; clicking it opens the session.
 */
export const useNotice = create<{ id: string | null; show(id: string | null): void }>()((set) => ({
  id: new URLSearchParams(location.search).get("notify"),
  show: (id) => set({ id }),
}));

function previewBody({ pending: card, startupBlocked, error, turns }: Transcript, strings: NoticeStrings, t: Translate) {
  if (startupBlocked) return strings.notify.waiting;
  if (card) {
    const kind = card.kind === "terminal" ? card.subject : card.kind;
    const summary = card.kind === "question" ? card.questions[0]?.question : "title" in card ? card.title : undefined;
    return pendingText(strings, kind === "plan" ? "plan_approval" : kind, summary, "prompt" in card ? card.prompt : undefined);
  }
  if (error) return error.code === "agent_exited" ? strings.notify.agentExited : errorSentence(t, error.code, "errors.cannotContinue");
  const reply = turns.at(-1)?.reply?.find((block) => "md" in block);
  const first = reply && parse(reply.md).children[0];
  return (first && firstSentence(plainText(first))) || strings.settings.notify.done;
}

export function SystemNotice() {
  const t = useT();
  const secondary = useNotice((s) => s.id);
  const banner = useBanner();
  const work = useSample();
  const id = banner && work ? work.session : secondary;
  const show = useNotice((s) => s.show);
  const open = useStore((s) => s.openSession);
  const platform = usePlatform();
  const lang = useStore((s) => s.lang);
  const session = useStore((s) => id && s.snap.sessions.find((x) => x.id === id));
  const machine = useStore((s) => session && s.snap.machines.find((m) => m.id === session.machine)?.name);
  if (!session || !(platform.preview || platform.host === "browser")) return null;

  const title = t("notify.title", { session: session.title, machine: machine ?? session.machine });
  const body = banner?.category === "error" ? t("background.wake.taskFailed", { label: banner.label }) : previewBody(transcriptOf(session, lang), STRINGS[lang], t);
  const mark = icons.marks[session.agent];
  return (
    <a
      href={`#session-${encodeURIComponent(session.id)}`}
      onClick={(event) => {
        event.preventDefault();
        if (banner) return openBanner();
        open(session.id);
        show(null);
      }}
      data-open=""
      data-work-notice={banner?.item}
      className="menu-popup fixed top-2 right-2 z-50 flex w-notice items-center gap-1 rounded-ask px-2 py-1 text-small text-text outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
      style={{ maxWidth: "calc(100% - 4 * var(--spacing))" }}
    >
      <span className="size-4.5 shrink-0 rounded-row" style={LOGO.appIcon}>
        <CoveLogo className="size-full scale-72" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-tight">
        <span className="flex items-baseline gap-1">
          <span className="min-w-0 flex-1 truncate font-semibold">{title}</span>
          <span data-notice-time="" className="shrink-0 text-caption text-text3">
            {t("notify.now")}
          </span>
        </span>
        <span className="flex items-start gap-1">
          <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{body}</span>
          {mark && (
            <span className="size-(--text-small--line-height) shrink-0 overflow-hidden">
              <img src={mark} data-notice-agent={session.agent} alt={t(`agent.${session.agent}`)} className="size-full" style={{ scale: icons.scale }} />
            </span>
          )}
        </span>
      </span>
    </a>
  );
}
