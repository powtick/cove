// Non-recursive file/directory watcher abstraction isolated in `platform/`.
import { watch as nodeFsWatch } from "node:fs";

export interface FsWatchHandle {
  close(): void;
}

export interface FsWatchFactory {
  watch(absPath: string, onEvent: (filename?: string) => void): FsWatchHandle;
}

export function createNodeFsWatchFactory(): FsWatchFactory {
  return {
    watch(absPath, onEvent) {
      const watcher = nodeFsWatch(absPath, { recursive: false, persistent: false }, (_eventType, filename) => {
        if (typeof filename === "string" && filename.length > 0) {
          onEvent(filename);
        } else {
          onEvent(undefined);
        }
      });
      watcher.on("error", () => {
        // Closed or removed targets emit benign watcher errors; ignore so node stays healthy.
      });
      return {
        close() {
          watcher.close();
        },
      };
    },
  };
}
