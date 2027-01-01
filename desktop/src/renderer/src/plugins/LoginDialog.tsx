import type { Plugin, PluginEvent, PluginLoginStep } from "@cove/backend/ops";
import { Check, Copy, ExternalLink } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useWhen } from "../devices/model";
import { useT } from "../i18n";
import { Button, Field, TextField } from "../ui/Form";
import { IconButton } from "../ui/IconButton";
import { Qr } from "../ui/Qr";
import { useCopied } from "../ui/useCopied";
import { ask, ownerOf } from "./api";
import { PluginIcon, RowFailure } from "./Parts";
import { attempt, usePluginPages } from "./store";

interface Props {
  readonly domain: string;
  readonly plugin: Plugin;
  readonly add?: boolean;
  readonly onClose: () => void;
}

/**
 * Signing in to a plugin's service: its steps come with the plugin and are the same on every client, so one started here
 * can go on on the phone. Cancel gives the sign-in up; closing the dialog leaves it to go on with.
 */
export function LoginBody({ domain, plugin, add, onClose }: Props) {
  const t = useT();
  const at = `login:${plugin.id}`;
  const { login } = plugin;
  const busy = usePluginPages((s) => s.busy[at] === true);
  // Signed in is a sign-in that was there and is gone, with an account to show for it.
  const [seen, setSeen] = useState(false);
  if (login && !seen) setSeen(true);
  const done = seen && !login && plugin.account !== undefined && plugin.state !== "needs_login" && plugin.state !== "login_expired";
  const start = () =>
    runDetached(
      "plugins.login",
      attempt(at, () => ask(domain, "plugin/login_start", { plugin: plugin.id, ...(add ? { add: true } : { account: ownerOf(plugin) }) })),
    );
  const begun = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the dialog opens.
  useEffect(() => {
    if (begun.current) return;
    begun.current = true;
    if (!login || login.failure) start();
  }, []);
  if (done) return <SignedIn domain={domain} plugin={plugin} onClose={onClose} />;
  const cancel = () => {
    if (login) runDetached("plugins.login", ask(domain, "plugin/login_cancel", { plugin: plugin.id, login: login.id }));
    onClose();
  };
  const answer = (values: Record<string, string>) =>
    login &&
    runDetached(
      "plugins.login",
      attempt(at, () => ask(domain, "plugin/login_answer", { plugin: plugin.id, login: login.id, turn: login.turn, values })),
    );
  const step = login?.failure ? undefined : login?.step;
  return (
    <div className="flex flex-col gap-2 p-2" data-form="login">
      <Title domain={domain} plugin={plugin} text={t(add ? "plugins.addAccountTo" : "plugins.loginTo", { name: plugin.name })} />
      <RowFailure at={at} fallback="plugins.errors.login" />
      {login?.failure && <p className="m-0 text-base text-err">{t(`plugins.loginFailure.${login.failure}`)}</p>}
      {!login?.failure && login?.error && (
        <p role="alert" className="m-0 text-small text-err wrap-anywhere">
          {login.error}
        </p>
      )}
      {step ? (
        <Step key={login?.turn} step={step} busy={busy} onAnswer={answer} onCancel={cancel} />
      ) : (
        <Foot onCancel={cancel}>
          {(login?.failure || !login) && (
            <Button tone="primary" disabled={busy} onClick={start}>
              {t(busy ? "plugins.loggingIn" : "plugins.startOver")}
            </Button>
          )}
          {login && !login.failure && <span className="flex h-button items-center px-1 text-small text-text2">{t("plugins.loggingIn")}</span>}
        </Foot>
      )}
    </div>
  );
}

function Title({ domain, plugin, text }: { domain: string; plugin: Plugin; text: string }) {
  return (
    <div className="flex items-center gap-1">
      <PluginIcon domain={domain} icon={plugin.icon} />
      <h2 className="m-0 min-w-0 truncate text-h3 text-text">{text}</h2>
    </div>
  );
}

function Foot({ onCancel, children }: { onCancel: () => void; children?: ReactNode }) {
  const t = useT();
  return (
    <div className="flex justify-end gap-1">
      <Button tone="ghost" onClick={onCancel}>
        {t("tasks.cancel")}
      </Button>
      {children}
    </div>
  );
}

interface StepProps<S> {
  readonly step: S;
  readonly busy: boolean;
  readonly onAnswer: (values: Record<string, string>) => void;
  readonly onCancel: () => void;
}
type Of<K extends PluginLoginStep["kind"]> = Extract<PluginLoginStep, { kind: K }>;

function Step({ step, ...props }: StepProps<PluginLoginStep>) {
  if (step.kind === "form") return <FormStep step={step} {...props} />;
  return step.kind === "page" ? <PageStep step={step} {...props} /> : <QrStep step={step} {...props} />;
}

function FormStep({ step, busy, onAnswer, onCancel }: StepProps<Of<"form">>) {
  const t = useT();
  const [values, setValues] = useState<Record<string, string>>({});
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const ready = !busy && step.fields.every((field) => !field.required || (values[field.key] ?? "").trim() !== "");
  const send = () => ready && onAnswer(values);
  return (
    <>
      {step.title && <p className="m-0 text-base text-text">{step.title}</p>}
      <div className="form-fields">
        {step.fields.map((field, i) => (
          <Field key={field.key} label={field.label} last={i === step.fields.length - 1}>
            <TextField
              {...(i === 0 && { ref: first })}
              label={field.label}
              value={values[field.key] ?? ""}
              secret={field.type === "password"}
              disabled={busy}
              onChange={(value) => setValues({ ...values, [field.key]: value })}
              onEnter={send}
            />
          </Field>
        ))}
      </div>
      <Foot onCancel={onCancel}>
        <Button tone="primary" disabled={!ready} onClick={send}>
          {t(busy ? "plugins.loggingIn" : "plugins.login")}
        </Button>
      </Foot>
    </>
  );
}

/** A page to open: with a code to type there, or a field for what it gives back. */
function PageStep({ step, busy, onAnswer, onCancel }: StepProps<Of<"page">>) {
  const t = useT();
  const [pasted, setPasted] = useState("");
  const { code, paste } = step;
  const ready = !busy && pasted.trim() !== "";
  const send = () => ready && paste !== undefined && onAnswer({ code: pasted.trim() });
  const [copied, copy] = useCopied("copy_code");
  return (
    <>
      {code !== undefined && (
        <div className="flex flex-col gap-tight">
          <span className="text-small text-text2">{t("plugins.enterCode")}</span>
          <span className="flex items-center gap-1">
            <code className="rounded-card bg-fill px-2 py-1 font-mono text-h1 text-text select-text">{code}</code>
            <IconButton icon={copied ? Check : Copy} label={t("menu.copy")} onClick={() => copy(code)} />
          </span>
        </div>
      )}
      {paste !== undefined && (
        <div className="form-fields">
          <Field last label={paste}>
            <TextField label={paste} value={pasted} disabled={busy} onChange={setPasted} onEnter={send} />
          </Field>
        </div>
      )}
      <Foot onCancel={onCancel}>
        <Button tone={paste === undefined ? "primary" : "secondary"} icon={ExternalLink} onClick={() => window.open(step.url, "_blank", "noreferrer")}>
          {t("plugins.openPage")}
        </Button>
        {paste !== undefined && (
          <Button tone="primary" disabled={!ready} onClick={send}>
            {t(busy ? "plugins.loggingIn" : "plugins.login")}
          </Button>
        )}
      </Foot>
    </>
  );
}

function QrStep({ step, onCancel }: StepProps<Of<"qr">>) {
  const t = useT();
  return (
    <>
      <div className="flex flex-col items-center gap-1">
        <Qr text={step.content} label={t("plugins.qr")} />
        {step.hint && <p className="m-0 text-small text-text2">{step.hint}</p>}
      </div>
      <Foot onCancel={onCancel} />
    </>
  );
}

/** Signed in: the service's latest events show that it works. What the plugin still needs comes next. */
function SignedIn({ domain, plugin, onClose }: Props) {
  const t = useT();
  const when = useWhen();
  const [events, setEvents] = useState<readonly PluginEvent[]>([]);
  const account = ownerOf(plugin);
  const running = plugin.state === "running";
  useEffect(() => {
    if (!running) return;
    // Only to show: a plugin that cannot tell leaves the list out.
    ask(domain, "plugin/recent", { plugin: plugin.id, account })
      .then((result) => setEvents(result.events.slice(0, 3)))
      .catch(() => undefined);
  }, [domain, plugin.id, account, running]);
  const more = plugin.state === "needs_settings";
  return (
    <div className="flex flex-col gap-2 p-2" data-form="signed-in">
      <Title domain={domain} plugin={plugin} text={t("plugins.connected")} />
      <p className="m-0 text-base text-text2">{plugin.account?.name}</p>
      {events.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 rounded-row bg-fill px-2 py-1">
          {events.map((event) => (
            <li key={event.id} className="flex min-w-0 items-center gap-2 text-small">
              <span className="min-w-0 flex-1 truncate text-text">{event.title}</span>
              <time dateTime={event.at} className="shrink-0 text-text3">
                {when(event.at)}
              </time>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end">
        <Button tone="primary" onClick={() => (more ? usePluginPages.getState().ask({ kind: "settings", domain, id: plugin.id, owner: account }) : onClose())}>
          {t(more ? "plugins.settings" : "plugins.done")}
        </Button>
      </div>
    </div>
  );
}
