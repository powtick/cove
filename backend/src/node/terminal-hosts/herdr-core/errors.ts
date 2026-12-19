// Connection errors from the herdr-core adapter: Bun reports a missing named pipe as ENOENT and an
// access-denied or busy Windows pipe as ECONNREFUSED (errno -4078); POSIX permission errors stay EACCES/EPERM.
import { TERMINAL_HOST_ACCESS_DENIED, TERMINAL_HOST_UNAVAILABLE, TerminalHostError } from "../host.js";

export function hostAccessDenied(error: unknown, platform: NodeJS.Platform): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  return code === "EACCES" || code === "EPERM" || (platform === "win32" && code === "ECONNREFUSED");
}

export function asUnavailable(error: unknown, platform: NodeJS.Platform): TerminalHostError {
  if (error instanceof TerminalHostError) return error;
  if (hostAccessDenied(error, platform)) return new TerminalHostError(TERMINAL_HOST_ACCESS_DENIED, "hc is running with higher privileges or the pipe is busy");
  return new TerminalHostError(TERMINAL_HOST_UNAVAILABLE, error instanceof Error ? error.message : String(error));
}

export function isConnectionFailure(error: unknown): boolean {
  if (error instanceof TerminalHostError) return error.code === TERMINAL_HOST_UNAVAILABLE || error.code === TERMINAL_HOST_ACCESS_DENIED;
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  return code === "ENOENT" || code === "ECONNREFUSED" || code === "EACCES" || code === "EPERM";
}
