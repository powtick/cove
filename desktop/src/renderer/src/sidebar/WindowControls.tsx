import { usePlatform } from "../platform";

const LIGHTS = ["close", "minimize", "zoom"] as const;

/**
 * Room for the window controls the OS draws in our top-left corner (macOS traffic lights). Inside
 * Electron the space stays empty; the browser preview of the app draws gray stand-ins; a plain
 * browser has none, so nothing is reserved.
 */
export function WindowControls() {
  const platform = usePlatform();
  if (!platform.capabilities.insetWindowControls) return null;
  return (
    <div className="flex shrink-0 items-center gap-1" aria-hidden="true">
      {LIGHTS.map((light) => (
        <span key={light} className={`size-light rounded-pill ${platform.preview ? "bg-line-strong" : ""}`} />
      ))}
    </div>
  );
}
