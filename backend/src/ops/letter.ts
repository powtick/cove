// The gateway wraps the text a peer sees. Readers only unwrap a letter attributed by the gateway.
import { type Ext, type InputPart, isJsonObject } from "@agent-bridge/protocol";

function escapeAttribute(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function letterParts(parts: readonly InputPart[], session: string, name?: string | null): InputPart[] {
  const open = `<cove from="${escapeAttribute(session)}"${name ? ` name="${escapeAttribute(name)}"` : ""}>`;
  const wrapped = [...parts];
  const first = wrapped[0];
  if (first?.type === "text") wrapped[0] = { ...first, text: open + first.text };
  else wrapped.unshift({ type: "text", text: open });
  const last = wrapped.at(-1);
  if (last?.type === "text") wrapped[wrapped.length - 1] = { ...last, text: last.text + "</cove>" };
  else wrapped.push({ type: "text", text: "</cove>" });
  return wrapped;
}

export function letterText(text: string, ext?: Ext): string {
  const from = isJsonObject(ext?._cove) ? ext._cove.from : undefined;
  if (!isJsonObject(from) || from.kind !== "agent" || typeof from.session !== "string") return text;
  const open = text.match(/^<cove from="([^"]*)"(?: name="[^"]*")?>/u);
  if (open?.[1] !== escapeAttribute(from.session) || !text.endsWith("</cove>")) return text;
  return text.slice(open[0].length, -"</cove>".length);
}
