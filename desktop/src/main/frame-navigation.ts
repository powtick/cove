interface Frame {
  readonly processId: number;
  readonly frameToken: string;
  readonly url: string;
}

interface Navigation {
  readonly url: string;
  readonly isMainFrame: boolean;
  readonly initiator?: Frame | null;
  readonly frame: Frame | null;
}

/** The shell gets a single document from its parent. It must never be a navigation source
 * or a destination for another document, even after a same-document history change. */
export function allowsFrameNavigation({ url, isMainFrame, initiator, frame }: Navigation, app: Frame, shell: string): boolean {
  const preview = (source: Frame | null | undefined) => source?.url.split(/[?#]/, 1)[0] === shell;
  if (preview(initiator) || preview(frame)) return false;
  const fromApp = !!app.frameToken && initiator?.processId === app.processId && initiator.frameToken === app.frameToken;
  if (isMainFrame) return !initiator || fromApp;
  if (url === shell || url.startsWith("blob:")) return fromApp;
  return url.startsWith("chrome-extension:") || url === "about:blank";
}
