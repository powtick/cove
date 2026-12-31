// What a plugin wrote, kept in memory while the hub runs. Values it was given as secrets are masked.
import { PLUGIN_LOG_LINE_MAX_CHARS, PLUGIN_LOG_LINES } from "../../../shared/constants.js";

export interface LogLine {
  readonly at: string;
  readonly text: string;
}

/** Shorter values are too likely to be ordinary words. */
const MASKED_MIN_CHARS = 6;

export class PluginLog {
  readonly #now: () => Date;
  #lines: LogLine[] = [];
  #secrets: readonly string[] = [];

  constructor(now: () => Date) {
    this.#now = now;
  }

  get lines(): readonly LogLine[] {
    return this.#lines;
  }

  hide(secrets: readonly string[]): void {
    this.#secrets = secrets.filter((secret) => secret.length >= MASKED_MIN_CHARS);
  }

  mask(text: string): string {
    text = text.replace(/[^\s"']*[\\/]\.calls[\\/]\.uploads[\\/][a-f0-9]{64}/g, "[file]");
    return this.#secrets.reduce((masked, secret) => masked.replaceAll(secret, "•••"), text);
  }

  write(text: string): void {
    this.#lines = [...this.#lines.slice(1 - PLUGIN_LOG_LINES), { at: this.#now().toISOString(), text: this.mask(text).slice(0, PLUGIN_LOG_LINE_MAX_CHARS) }];
  }
}
