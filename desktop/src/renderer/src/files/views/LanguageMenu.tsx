import { ChevronDown } from "lucide-react";
import { useT } from "../../i18n";
import { LANGUAGE_NAMES, type Language } from "../../shared";
import { DropMenu, MenuItem, MenuSeparator } from "../../ui/ContextMenu";
import { Icon } from "../../ui/Icon";

const LANGUAGES = (Object.keys(LANGUAGE_NAMES) as Language[]).sort((a, b) => LANGUAGE_NAMES[a].localeCompare(LANGUAGE_NAMES[b]));

/**
 * Under the source, at the right: the language its colors follow (design/files.md §7), chosen from a menu when the
 * name and first line guessed wrong. The choice holds for this file while it stays open.
 */
export function LanguageMenu({ language, onPick }: { language: Language | null; onPick: (language: Language | null) => void }) {
  const t = useT();
  const name = language ? LANGUAGE_NAMES[language] : t("files.plainText");
  return (
    <div className="flex h-row shrink-0 items-center justify-end border-t border-hair px-1" data-language-bar="">
      <DropMenu
        label={t("files.language")}
        title={t("files.language")}
        side="bottom"
        align="end"
        className="flex h-act items-center gap-tight rounded-item px-1 text-caption text-text3 hover:bg-fill hover:text-text"
        trigger={
          <>
            <span data-file-language={language ?? ""}>{name}</span>
            <Icon icon={ChevronDown} className="size-icon-sm" />
          </>
        }
        menu={
          <>
            <MenuItem checked={language === null} onClick={() => onPick(null)}>
              {t("files.plainText")}
            </MenuItem>
            <MenuSeparator />
            {LANGUAGES.map((id) => (
              <MenuItem key={id} checked={language === id} onClick={() => onPick(id)}>
                {LANGUAGE_NAMES[id]}
              </MenuItem>
            ))}
          </>
        }
      />
    </div>
  );
}
