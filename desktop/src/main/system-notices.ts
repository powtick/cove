// The OS's notifications as notices.ts uses them: Electron's Notification. Each shown one is kept until it is
// withdrawn, so its click still opens the session; a run that starts while an earlier run's notifications are
// still in Notification Center takes them over (macOS keeps them by the hub's id, which is their identifier).

import { Notification, nativeImage } from "electron";
import type { NoticeOs } from "./notices";

export async function systemNotices(): Promise<NoticeOs> {
  const live = new Map<string, Notification>();
  // Only a signed macOS build has a history; elsewhere there is nothing to take over.
  const earlier = new Map<string, Notification>();
  if (process.platform === "darwin") {
    for (const n of await Notification.getHistory().catch(() => [])) if (n.id) earlier.set(n.id, n);
  }
  const keep = (id: string, n: Notification, open: () => void) => {
    n.on("click", open);
    live.set(id, n);
  };
  return {
    show: (notice, open) => {
      if (!Notification.isSupported()) return;
      earlier.delete(notice.id);
      // The same id replaces the one up, in place.
      const n = new Notification({
        id: notice.id,
        groupId: notice.group,
        title: notice.title,
        body: notice.body,
        silent: notice.silent,
        ...(notice.icon && { icon: nativeImage.createFromDataURL(notice.icon) }),
      });
      keep(notice.id, n, open);
      n.show();
    },
    adopt: (id, open) => {
      const n = earlier.get(id);
      if (live.has(id) || !n) return;
      earlier.delete(id);
      keep(id, n, open);
    },
    remove: (id) => {
      const n = live.get(id) ?? earlier.get(id);
      live.delete(id);
      earlier.delete(id);
      if (n) n.close();
      else if (process.platform === "darwin") Notification.remove(id);
    },
  };
}
