import type { LateRefs } from "./runtime-builders.js";
import type { TerminalHost } from "./terminal-hosts/host.js";

/** The first inventory may arrive after the initial check. A newer doctor call takes precedence. */
export async function recheckOnFirstInventory(host: TerminalHost, refs: LateRefs) {
  const pending = refs.terminalCheck;
  if (!pending) return;
  const initial = await pending;
  if (initial?.ok === false && refs.terminalCheck === pending) await diagnoseAndReportTerminalHost(host, refs, false);
}

/** Reuse the latest check on reconnect. Explicit doctor calls queue behind any probe or repair in progress. */
export async function diagnoseAndReportTerminalHost(host: TerminalHost, refs: LateRefs, fix?: boolean) {
  if (!host.diagnose) return;
  if (fix !== undefined || !refs.terminalCheck) {
    const run = () => host.diagnose?.(fix ?? false);
    refs.terminalCheck = refs.terminalCheck?.then(run, run) ?? Promise.resolve(run());
  }
  const pending = refs.terminalCheck;
  const result = await pending;
  if (result?.login_keychain && refs.terminalCheck === pending) refs.control?.sendLoginKeychain(result.login_keychain);
  return result;
}
