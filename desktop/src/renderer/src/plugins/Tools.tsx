import type { Plugin, PluginTool, PluginToolResult } from "@cove/backend/ops";
import { Play } from "lucide-react";
import { useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { useConfirm } from "../ui/Confirm";
import { Button, TextArea } from "../ui/Form";
import { ask, newRequestId } from "./api";
import { Chevron, DisclosureButton } from "./Disclosure";
import { Part, RowFailure } from "./Parts";
import { AccountPicker } from "./PluginMenu";
import { attempt, usePluginPages } from "./store";
import { argumentsOf, blankArguments, canTry, parsedArguments } from "./tool-arguments";

/** The tools agents get from a plugin; one opens in place to its arguments, to try it by hand. */
export function Tools({ domain, plugin, tools }: { domain: string; plugin: Plugin; tools: readonly PluginTool[] }) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(null);
  if (tools.length === 0) return null;
  return (
    <Part title={t("plugins.tools")} count={tools.length}>
      <ul className="m-0 flex list-none flex-col p-0">
        {tools.map((tool) => (
          <li key={tool.name} className="flex flex-col">
            <div className="relative -mx-1 flex min-h-option items-center gap-1 rounded-row px-1 hover:bg-fill">
              {canTry(tool.input_schema) && <DisclosureButton label={tool.title} open={open === tool.name} onClick={() => setOpen(open === tool.name ? null : tool.name)} />}
              <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-1">
                <span className="min-w-0 truncate text-base text-text">{tool.title}</span>
                <code className="min-w-0 truncate font-mono text-code text-text3">{`${plugin.key}__${tool.name}`}</code>
              </span>
              {canTry(tool.input_schema) && <Chevron open={open === tool.name} />}
            </div>
            {open === tool.name && canTry(tool.input_schema) && <TryTool domain={domain} plugin={plugin} tool={tool} />}
          </li>
        ))}
      </ul>
    </Part>
  );
}

function TryTool({ domain, plugin, tool }: { domain: string; plugin: Plugin; tool: PluginTool }) {
  const t = useT();
  const at = `tool:${plugin.id}:${tool.name}`;
  const busy = usePluginPages((s) => s.busy[at] === true);
  const [owner, choose] = useState<string>();
  const account = plugin.accounts?.length === 1 ? plugin.accounts[0] : plugin.accounts?.find((a) => a.id === owner);
  const [text, setText] = useState(() => blankArguments(tool.input_schema));
  const [result, setResult] = useState<PluginToolResult | null>(null);
  const input = parsedArguments(text);
  const list = argumentsOf(tool.input_schema);
  const run = () => {
    if (!input) return;
    setResult(null);
    runDetached(
      "plugins.tool",
      attempt(at, async () => setResult(await ask(domain, "plugin/call_tool", { request_id: newRequestId(), plugin: plugin.id, account: account?.id, tool: tool.name, arguments: input }))),
    );
  };
  // Trying a tool that writes does it for real.
  const start = () =>
    tool.access === "read" ? run() : useConfirm.getState().open({ title: t("plugins.tryAsk", { name: tool.title }), body: t("plugins.tryBody"), action: t("plugins.try"), safe: true, run });
  return (
    <div className="flex flex-col gap-1 pt-tight pb-2 pl-2">
      <p className="m-0 text-small text-text2">{tool.description}</p>
      <AccountPicker
        plugin={plugin}
        value={owner}
        choose={(id) => {
          choose(id);
          setResult(null);
        }}
        required
      />
      {list.length > 0 && (
        <dl className="props m-0 gap-x-2 gap-y-tight text-small">
          {list.map((argument) => (
            <div key={argument.name} className="contents">
              <dt className="font-mono text-code text-text">{argument.name}</dt>
              <dd className="m-0 min-w-0 text-text2 wrap-anywhere">{argument.text}</dd>
            </div>
          ))}
        </dl>
      )}
      <TextArea mono label={t("plugins.arguments")} value={text} rows={Math.min(8, text.split("\n").length)} invalid={input === undefined} onChange={setText} />
      <div className="flex justify-end">
        <Button icon={Play} disabled={busy || input === undefined || (plugin.accounts ? account?.state : plugin.state) !== "running"} onClick={start}>
          {t(busy ? "plugins.trying" : "plugins.try")}
        </Button>
      </div>
      <RowFailure at={at} fallback="plugins.errors.try" />
      {result && <Result result={result} />}
    </div>
  );
}

function Result({ result }: { result: PluginToolResult }) {
  const t = useT();
  return (
    <section aria-label={t("plugins.result")} className="flex max-h-composer-new-max flex-col gap-1 overflow-auto rounded-row bg-fill px-2 py-1 select-text">
      {result.content.map((part, i) =>
        part.type === "text" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a result never changes its order.
          <pre key={i} className={`m-0 font-mono text-code whitespace-pre-wrap wrap-anywhere ${result.isError ? "text-err" : "text-text"}`}>
            {part.text}
          </pre>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a result never changes its order.
          <img key={i} alt="" src={`data:${part.mimeType};base64,${part.data}`} className="max-w-full self-start rounded-row" />
        ),
      )}
    </section>
  );
}
