import { ChevronDown } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Chip } from "../detail/NewSessionTarget";
import { useT } from "../i18n";
import { DropMenu, type MenuActions, MenuItem, SubMenu } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { ChoiceMark, DestinationList } from "./DestinationList";
import { type Choice, type Destination, ICONS, type Kind, type Mode, type Offers } from "./destinations";

const LABELS: Record<Mode, string> = { session: "eventsUI.toSession", topic: "eventsUI.toTopic", new_session: "eventsUI.newSession", new_topic: "eventsUI.newTopic", same: "tasks.same" };
const kindOf = (mode: Mode): Kind => (mode === "topic" || mode === "new_topic" ? "topic" : "session");

interface Props {
  domain: string;
  value: Destination;
  /** What there is to pick from. */
  offers: Offers;
  /** The domain has topics. */
  topics: boolean;
  onChange: (value: Destination) => void;
  /** An automation starts sessions, or one it goes on in, and never a topic. */
  automation?: boolean;
  /** Where the focus goes after a pick; without it, back to the button. */
  prompt?: () => HTMLElement | null;
}

/**
 * Where something goes (components §11): “Session” and “Topic” over what each can be. “Existing” only leads to the list
 * of them, over the same button: until one is picked there, nothing changed. Both picks stay while going between them.
 */
export function DestinationPicker({ domain, value, offers, topics, onChange, automation = false, prompt }: Props) {
  const t = useT();
  const { mode } = value;
  const kind = mode === "session" || mode === "topic" ? mode : null;
  const first = useRef<HTMLButtonElement>(null);
  const second = useRef<HTMLButtonElement>(null);
  const shut = useRef<MenuActions>(null);
  /** The list opened over the first button: its rows stay in it while it closes. */
  const [listed, list] = useState<{ of: Kind; open: boolean }>();
  /** What was picked in the menu that is closing. */
  const picked = useRef<Mode | null>(null);
  const label = t(automation && mode === "new_session" ? "tasks.everyNew" : LABELS[mode]);

  const pick = (next: Mode) => {
    picked.current = next;
    if (next !== "session" && next !== "topic") onChange({ ...value, mode: next });
  };
  const choose = (of: Kind, choice: Choice) => {
    picked.current = of;
    onChange({ ...value, mode: of, [of]: choice });
  };
  const opened = () => {
    picked.current = null;
  };
  const after = (from: typeof first) => () => (picked.current && prompt?.()) || from.current;
  const item = (next: Mode, name: string) => (
    <MenuItem checked={mode === next} onClick={() => pick(next)}>
      {t(name)}
    </MenuItem>
  );
  const listOf = (of: Kind, close: () => void) => (
    <DestinationList
      domain={domain}
      kind={of}
      selected={value[of]}
      onPick={(choice) => {
        choose(of, choice);
        close();
      }}
    />
  );
  // Leaving the menu for the list keeps the focus here: the list opens at this button.
  const toList = () => (picked.current === "session" || picked.current === "topic" ? first.current : after(first)());
  const branch = (of: Kind, items: ReactNode) => <SubMenu icon={ICONS[of]} checked={kindOf(mode) === of} label={t("eventsUI." + of)} finalFocus={toList} menu={items} />;
  const existing = (of: Kind) => (offers[of] || value[of]) && item(of, "eventsUI.existing");
  const closeList = () => list(listed && { ...listed, open: false });
  return (
    <div className="contents" data-destination="">
      <DropMenu
        side="top"
        triggerRef={first}
        label={automation ? t("tasks.session") : label}
        className="shrink-0 rounded-item"
        finalFocus={toList}
        onOpen={opened}
        onClosed={() => {
          const next = picked.current;
          if (next !== "session" && next !== "topic") return;
          // The button has the focus again a frame later: the list takes it from there.
          requestAnimationFrame(() => {
            picked.current = null;
            list({ of: next, open: true });
          });
        }}
        trigger={<Chip icon={ICONS[kindOf(mode)]} text={label} />}
        menu={
          <>
            {branch(
              "session",
              <>
                {item("new_session", automation ? "tasks.each" : "eventsUI.new")}
                {automation && item("same", "tasks.one")}
                {existing("session")}
              </>,
            )}
            {topics &&
              (automation
                ? (offers.topic || value.topic) && (
                    <MenuItem icon={ICONS.topic} checked={mode === "topic"} onClick={() => pick("topic")}>
                      {t("eventsUI.topic")}
                    </MenuItem>
                  )
                : branch(
                    "topic",
                    <>
                      {item("new_topic", "eventsUI.new")}
                      {existing("topic")}
                    </>,
                  ))}
          </>
        }
      />
      <DropMenu
        side="top"
        label={t(listed?.of === "topic" ? "eventsUI.topic" : "eventsUI.session")}
        at={{ open: listed?.open === true, anchor: first, close: closeList }}
        onOpen={opened}
        finalFocus={after(first)}
        menu={listed && listOf(listed.of, closeList)}
      />
      {kind && (
        <DropMenu
          side="top"
          key={kind}
          actions={shut}
          triggerRef={second}
          label={value[kind]?.title || t("detail.untitled")}
          className="min-w-0 rounded-item"
          finalFocus={after(second)}
          onOpen={opened}
          trigger={
            <span className="flex h-hit max-w-full min-w-0 items-center gap-tight rounded-item px-1 text-small text-text2 hover:bg-fill hover:text-text">
              {kind === "session" && <ChoiceMark kind={kind} choice={value[kind]} small />}
              <span className="max-w-label truncate">{value[kind]?.title || t("detail.untitled")}</span>
              <Icon icon={ChevronDown} className="size-icon-sm shrink-0 text-text3" />
            </span>
          }
          menu={listOf(kind, () => shut.current?.close())}
        />
      )}
    </div>
  );
}
