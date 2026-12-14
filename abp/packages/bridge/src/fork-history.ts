import type { Decoder } from "@agent-bridge/adapter";
import { knownItemBody, type RawData, type RawRecord, type Turn } from "@agent-bridge/protocol";
import type { TurnPage } from "./types.js";

/** The child assigns its own raw sequence numbers to native attachment records. */
export type ForkHistory = (copy: (data: RawData) => number) => Iterable<RawData>;

interface ForkReader {
  page(before: number, receive: (page: TurnPage) => void): void;
  raw(seq: number, receive: (records: readonly RawRecord[]) => void): void;
  fail(reason: string): void;
  ready(history: ForkHistory): void;
}

/** Reads the confirmed prefix oldest first, including the native records referenced by its attachments. */
export function readForkHistory(at: Turn, count: number, encode: NonNullable<Decoder["forkHistory"]>, io: ForkReader): void {
  const pages: TurnPage[] = [];
  const receive = (result: TurnPage) => {
    pages.push(result);
    if (result.has_more_before && result.turns.length) return io.page(result.turns[0]!.pos, receive);
    pages.reverse();
    const turns = pages.flatMap((page) => page.turns);
    if (turns.length !== count || turns.at(-1)?.id !== at.id) return io.fail("the fork point's history is incomplete");
    const interactions = pages.flatMap((page) => page.interactions);
    const items = pages.flatMap((page) => page.items);
    // Product references are already portable. Only raw:<seq>:<index> is local to the parent's log.
    const native = new Map<string, { seq: number; index: string }>();
    for (const item of items) {
      const body = knownItemBody(item.body);
      if (body?.type !== "user_message") continue;
      for (const { ref } of body.attachments ?? []) {
        const match = ref?.match(/^raw:(\d+):(\d+)$/);
        if (ref && match) native.set(ref, { seq: Number(match[1]), index: match[2]! });
      }
    }
    if (!native.size) return io.ready(() => encode({ turns, items, interactions }));
    const sources = new Map<number, RawData>();
    const needed = new Set([...native.values()].map((ref) => ref.seq)).values();
    const readNext = () => {
      const next = needed.next();
      if (!next.done) {
        return io.raw(next.value, (records) => {
          const source = records.find((record) => record.seq === next.value);
          if (!source) return io.fail("a fork attachment's raw record is missing");
          sources.set(source.seq, source.data);
          readNext();
        });
      }
      io.ready((copy) => {
        const copied = new Map([...sources].map(([seq, data]) => [seq, copy(data)]));
        const rebased = items.map((item) => {
          const body = knownItemBody(item.body);
          if (body?.type !== "user_message" || !body.attachments?.length) return item;
          const attachments = body.attachments.map((attachment) => {
            const from = attachment.ref && native.get(attachment.ref);
            return from ? { ...attachment, ref: `raw:${copied.get(from.seq)}:${from.index}` } : attachment;
          });
          return { ...item, body: { ...body, attachments } };
        });
        return encode({ turns, items: rebased, interactions });
      });
    };
    readNext();
  };
  io.page(at.pos + 1, receive);
}
