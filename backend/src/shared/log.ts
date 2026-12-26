// Structured one-line JSON logger (AGENTS.md: includes session id and request id, never tokens or message bodies).

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogFields {
  readonly session?: string;
  readonly request_id?: string;
  readonly [key: string]: unknown;
}

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  child(bound: LogFields): Logger;
}

export interface LoggerOptions {
  readonly now: () => number;
  readonly write?: (line: string) => void;
  readonly minLevel?: LogLevel;
  readonly base?: LogFields;
}

const LEVEL_RANK: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const REDACTED_KEYS = new Set([
  "token",
  "credential",
  "password",
  "passphrase",
  "secret",
  "api_key",
  "auth_token",
  "authorization",
  "bearer",
  "cookie",
  "body",
  "text",
  "message_body",
  "key",
  "private_key",
]);

const DIAGNOSTIC_KEYS = new Set(["reason", "error", "message", "detail", "cause", "stack", "code"]);

const ALLOWED_ERROR_NAMES = new Set([
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
  "AggregateError",
  "AbortError",
  "TimeoutError",
  "DOMException",
  "ZodError",
  "ControlRequestError",
]);

const POSIX_ERRNO_RE = /^E[A-Z0-9_]{1,31}$/;
const NODE_ERR_CODE_RE = /^ERR_[A-Z0-9_]{1,40}$/;
const EXIT_REASON_RE = /^exit:\d{1,5}$/;
const SIGNAL_REASON_RE = /^signal:SIG[A-Z0-9]{1,12}$/;

const ALLOWED_DIAGNOSTIC_CODES = new Set([
  "aborted",
  "already_exists",
  "attachment_failed",
  "auth_required",
  "binary_file",
  "cancelled",
  "checkpoint_failed",
  "cli_call_failed",
  "cli_dispatch_failed",
  "closed",
  "client_closed",
  "conflict",
  "control_closed",
  "control_dial_failed",
  "db_busy",
  "download_failed",
  "exited",
  "file_changed",
  "file_too_large",
  "forbidden",
  "frame_too_large",
  "frame_version",
  "heartbeat_timeout",
  "host_unreachable",
  "hub_offline",
  "hub_restarting",
  "hub_requested",
  "install_failed",
  "internal",
  "internal_error",
  "invalid_credentials",
  "invalid_frame",
  "invalid_json",
  "invalid_config",
  "invalid_params",
  "invalid_request",
  "invalid_rule",
  "invalid_subdir",
  "io_error",
  "launch_failed",
  "launch_params_failed",
  "link_open_failed",
  "link_refused",
  "link_silent",
  "method_not_found",
  "migration_failed",
  "migration_tampered",
  "migration_timed_out",
  "node_offline",
  "node_outdated",
  "node_removed",
  "not_a_directory",
  "not_a_file",
  "not_found",
  "not_initialized",
  "op_handler_missing",
  "op_returned_internal",
  "outbox_disk_full",
  "outbox_io_error",
  "outbox_permission",
  "path_denied",
  "ping_timeout",
  "rate_limited",
  "read_only_path",
  "reconnect",
  "record_refused",
  "result_unknown",
  "rollback_start_failed",
  "sample_failed",
  "schema_backup_failed",
  "schema_failed",
  "schema_mismatch",
  "schema_too_new",
  "send_failed",
  "session_startup_close_failed",
  "session_startup_reconcile_failed",
  "settings_merge_failed",
  "shutdown",
  "signature_invalid",
  "silent",
  "spawn_failed",
  "stopped",
  "superseded",
  "terminal_end_failed",
  "terminal_host_access_denied",
  "terminal_host_incompatible",
  "terminal_host_unavailable",
  "terminal_layer_failed",
  "terminal_orphaned",
  "terminal_reattach_deferred",
  "terminal_reattach_failed",
  "terminal_remove_failed",
  "terminal_repair_failed",
  "terminal_reopen_failed",
  "timeout",
  "unauthorized",
  "unavailable",
  "unsafe_ref",
  "update_in_progress",
  "update_unsupported",
  "upstream_removed",
  "upload_failed",
]);

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (REDACTED_KEYS.has(lower)) return true;
  return (
    lower.endsWith("_token") ||
    lower.endsWith("_secret") ||
    lower.endsWith("_password") ||
    lower.endsWith("_passphrase") ||
    lower.endsWith("_credential") ||
    lower.endsWith("_key") ||
    lower.endsWith("_cookie") ||
    lower.endsWith("_bearer")
  );
}

function isDiagnosticKey(key: string): boolean {
  return DIAGNOSTIC_KEYS.has(key.toLowerCase());
}

/** Returns whether `value` is a fixed, non-free-form diagnostic error code safe to emit in logs. */
export function isAllowedDiagnosticCode(value: string): boolean {
  return ALLOWED_DIAGNOSTIC_CODES.has(value) || POSIX_ERRNO_RE.test(value) || NODE_ERR_CODE_RE.test(value) || EXIT_REASON_RE.test(value) || SIGNAL_REASON_RE.test(value);
}

function readStringProp(target: object, key: string): string | undefined {
  if (!(key in target)) return undefined;
  const raw = Reflect.get(target, key);
  return typeof raw === "string" ? raw : undefined;
}

const ERROR_NAME_CODES: Readonly<Record<string, string>> = {
  ZodError: "schema_mismatch",
  AbortError: "aborted",
  TimeoutError: "timeout",
};

function readNodeErrorCode(error: object): string | undefined {
  if (!("nodeError" in error)) return undefined;
  const nodeError = Reflect.get(error, "nodeError");
  if (nodeError === null || typeof nodeError !== "object") return undefined;
  const name = readStringProp(nodeError, "name");
  return name !== undefined && isAllowedDiagnosticCode(name) ? name : undefined;
}

function extractObjectErrorCode(error: object): string | undefined {
  const code = readStringProp(error, "code");
  if (code !== undefined && isAllowedDiagnosticCode(code)) return code;
  const nodeCode = readNodeErrorCode(error);
  if (nodeCode !== undefined) return nodeCode;
  return error instanceof Error ? ERROR_NAME_CODES[error.name] : undefined;
}

/** Extracts an allowlisted diagnostic error code from an unknown error without exposing free-form messages. */
export function errorCodeForLog(error: unknown, fallback = "internal_error"): string {
  const safeFallback = isAllowedDiagnosticCode(fallback) ? fallback : "internal_error";
  if (typeof error === "string") {
    return isAllowedDiagnosticCode(error) ? error : safeFallback;
  }
  if (error !== null && typeof error === "object") {
    return extractObjectErrorCode(error) ?? safeFallback;
  }
  return safeFallback;
}

export function closeReasonCode(reason: string): string {
  return errorCodeForLog(reason.replaceAll(" ", "_"), "closed");
}

function sanitizeError(error: Error): { readonly name: string; readonly code: string } {
  const name = ALLOWED_ERROR_NAMES.has(error.name) ? error.name : "Error";
  return { name, code: errorCodeForLog(error) };
}

function sanitizeDiagnosticValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return isAllowedDiagnosticCode(value) ? value : "[redacted]";
  if (value instanceof Error) return sanitizeError(value);
  if (depth >= 4) return "[truncated]";
  if (Array.isArray(value)) return value.map((item) => sanitizeDiagnosticValue(item, depth + 1));
  if (typeof value === "object") return sanitizeObject(value, depth + 1);
  return "[redacted]";
}

function sanitizeField(key: string, value: unknown, depth: number): unknown {
  if (isSensitiveKey(key)) return "[redacted]";
  if (isDiagnosticKey(key)) return sanitizeDiagnosticValue(value, depth);
  return sanitizeValue(value, depth);
}

function sanitizeObject(value: object, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    out[k] = sanitizeField(k, v, depth);
  }
  return out;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) return sanitizeError(value);
  if (depth >= 4) return "[truncated]";
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, depth + 1));
  if (typeof value === "object") return sanitizeObject(value, depth + 1);
  return String(value);
}

export function createLogger(options: LoggerOptions): Logger {
  const minRank = LEVEL_RANK[options.minLevel ?? "info"];
  const write = options.write ?? ((line: string) => process.stderr.write(`${line}\n`));
  const base = options.base ?? {};

  const emit = (level: LogLevel, event: string, fields?: LogFields): void => {
    if (LEVEL_RANK[level] < minRank) return;
    const record: Record<string, unknown> = {
      at: new Date(options.now()).toISOString(),
      level,
      event,
    };
    const merged: Record<string, unknown> = { ...base, ...fields };
    for (const [k, v] of Object.entries(merged)) {
      if (v === undefined || k === "at" || k === "level" || k === "event") continue;
      record[k] = sanitizeField(k, v, 0);
    }
    write(JSON.stringify(record));
  };

  return {
    debug: (event, fields) => emit("debug", event, fields),
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
    child: (bound) =>
      createLogger({
        now: options.now,
        write,
        ...(options.minLevel === undefined ? {} : { minLevel: options.minLevel }),
        base: { ...base, ...bound },
      }),
  };
}

const noop = (): void => undefined;

export const noopLogger: Logger = {
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
  child() {
    return noopLogger;
  },
};
