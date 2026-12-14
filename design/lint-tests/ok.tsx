// expect: H5=0 H6=0 H9=0 H12=0 H13=0 H14=0 H15=0 H16=0   正对照：只用设计变量、登记过的动画和文字表；系统色只在开关上；字号只用五档
import { t } from "./i18n";

// 注释里可以写中文
export function Ok({ open }: { open: boolean }) {
  const n = open ? 1 : 0;
  return (
    <div className="w-(--size-sidebar) bg-side px-1 py-2 text-base text-text2 transition-none" data-open={!open}>
      {/* motion: Question card / permission card appearing */}
      <span className="transition-opacity duration-(--duration-base) ease-out">{t("search")}</span>
      <input placeholder={t("search")} aria-label={t("search")} />
      <p className="animate-none">{n !== 0 ? t("archive") : null}</p>
      <i className="size-(--size-mark)" />
      <p className="text-small font-semibold text-text2 text-center">{t("search")}</p>
      <p className="truncate text-caption text-text3 tabular-nums">{n}</p>
      <button type="button" role="switch" aria-checked={open} className="switch bg-fill2 data-checked:bg-system-accent" />
    </div>
  );
}
