/**
 * Reading an item's content (`item/content`): picking a field, slicing UTF-8
 * at character boundaries, and recovering a bridge-truncated field by decoding
 * the raw records it came from with a fresh decoder. Shared by the bridge and
 * an aggregator serving hosted stores.
 */
import { type AgentDefinition, type DecodeOutput, type Decoder, DecoderRunner, decoderName, facetOf, formOfSource } from "@agent-bridge/adapter";
import { type Item, knownEvent, type RawRecord, type Session, utf8Decode, utf8Encode } from "@agent-bridge/protocol";

/** A field of an item for `item/content`: `text`, `output`, `input`, or `content.<n>`. */
export function itemField(item: Item, field: string): unknown {
  const body = item.body as Record<string, unknown>;
  if (field === "text" || field === "output" || field === "input") return body[field];
  const m = /^content\.(\d+)$/.exec(field);
  if (!m || !Array.isArray(body.content)) return undefined;
  const block = body.content[Number(m[1])] as Record<string, unknown> | undefined;
  if (!block) return undefined;
  return block.text ?? block.patch ?? block.output ?? block.new_text ?? block.old_text;
}

/** The text of a field value (a bounded text, a string, or JSON). */
export function itemFieldText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as { text?: unknown }).text === "string") return (value as { text: string }).text;
  return JSON.stringify(value);
}

/** One page of an item's content, sliced at UTF-8 character boundaries. */
export interface ItemContentSlice {
  readonly text: string;
  readonly offset: number;
  readonly total_bytes: number;
  readonly eof: boolean;
}

/** Slices UTF-8 text at character boundaries for `item/content`. */
export function sliceItemContent(text: string, offset: number, length: number): ItemContentSlice {
  const bytes = utf8Encode(text);
  let start = Math.min(offset, bytes.length);
  while (start > 0 && start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start--;
  let end = Math.min(bytes.length, start + length);
  while (end < bytes.length && end > start && (bytes[end]! & 0xc0) === 0x80) end--;
  return { text: utf8Decode(bytes.subarray(start, end)), offset: start, total_bytes: bytes.length, eof: end >= bytes.length };
}

/**
 * Decodes the raw records an item came from with a fresh decoder to recover
 * untruncated fields (the bridge bounds long fields when storing items).
 */
export function decodeItemFromRaw(decoder: Decoder, item: Item, records: readonly RawRecord[], onError?: (error: unknown) => void): Item | undefined {
  const wanted = new Set(item.source.records ?? []);
  let found: Item | undefined;
  // Decoded as a log that is over: the timers still due run too (an item a hook started may wait for one).
  const run = new DecoderRunner(decoder, (error) => onError?.(error));
  const take = (output: DecodeOutput) => {
    for (const event of output.events) {
      const e = knownEvent(event);
      if ((e?.type === "item_added" || e?.type === "item_updated") && e.item.id === item.id) found = e.item;
    }
  };
  for (const record of records.filter((r) => wanted.has(r.seq)).sort((a, b) => a.seq - b.seq)) run.decode(record, take);
  run.drain(take);
  return found;
}

/** Recovers an item's untruncated body from the raw records it came from (`item/content` on a hosted store). */
export type ContentDecoder = (session: Session, item: Item, records: readonly RawRecord[]) => Item | undefined;

/**
 * Builds a {@link ContentDecoder} from the adapters the product bridges. Pass
 * it to an aggregator (`AggregatorOptions.contentDecoder`) so `item/content`
 * can recover bridge-truncated tool outputs and diffs from a hosted store
 * without reaching the upstream host.
 */
export function rawContentDecoder(adapters: readonly AgentDefinition[]): ContentDecoder {
  const byId = new Map(adapters.map((a) => [a.id, a]));
  return (session, item, records) => {
    const agent = byId.get(session.agent.id);
    const form = formOfSource(session.source);
    const facet = agent && form ? facetOf(agent, form) : undefined;
    if (!agent || !form || !facet) return undefined;
    const status: "supported" | "unsupported" | "untested" = session.agent.support === "supported" ? "supported" : session.agent.support === "unsupported" ? "unsupported" : "untested";
    const profile = {
      status,
      ...(session.agent.version === undefined ? {} : { agent_version: session.agent.version }),
      capabilities: session.capabilities,
      withheld: [],
      notes: [],
      diagnostics: [],
    };
    try {
      const decoder = facet.decoder({ profile, name: decoderName(agent, form) });
      return decodeItemFromRaw(decoder, item, records);
    } catch {
      return undefined;
    }
  };
}
