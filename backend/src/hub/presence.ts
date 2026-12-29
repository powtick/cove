// Where the person is: what each connection of a client last reported, in memory. After a restart nobody is there
// until a client says so.

export interface Attendance {
  readonly client: string;
  readonly active: boolean;
  /** The sessions on screen while the person is there. */
  readonly sessions: readonly string[];
  /** When the person last did something there. */
  readonly at: number;
}

/** Each connection reports for itself. Losing one cannot erase what another says. */
export class Presence {
  readonly #reports = new Map<string | symbol, Attendance>();

  report(connection: string | symbol, client: string, { active, sessions }: Pick<Attendance, "active" | "sessions">, now: number): void {
    const last = this.#reports.get(connection);
    this.#reports.set(connection, { client, active, sessions, at: active ? now : (last?.at ?? -Infinity) });
  }

  disconnect(connection: string | symbol): void {
    this.#reports.delete(connection);
  }

  /** Whether the person has this session in front of them. */
  viewing(session: string): boolean {
    return [...this.#reports.values()].some((report) => report.active && report.sessions.includes(session));
  }

  /** Which of these clients the person used last, if that was after `since`. */
  latest(since: number, clients: ReadonlySet<string>): string | undefined {
    return [...this.#reports.values()].filter((report) => report.active && report.at > since && clients.has(report.client)).sort((a, b) => b.at - a.at || a.client.localeCompare(b.client))[0]?.client;
  }
}
