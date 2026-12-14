// expect: H5=4 H6=4 H9=2 H12=1 H13=2 H14=2 H15=1 H16=2   反对照：电脑端 renderer 里的写法（系统色用在了勾选标记上；Tailwind 自带字号、老角色名）
import { t } from "./i18n";

export function Bad({ label }: { label: string }) {
  return (
    <div className="w-[260px] bg-[#1a1b1e] px-1.5" style={{ color: "#ffffff" }}>
      <span className="transition-opacity ease-in">{t("search")}</span>
      {/* motion: Selecting a session */}
      <span className="transition-colors duration-150">{t("nope_missing")}</span>
      <input placeholder="给 agent 发消息" />
      <input placeholder={label} aria-label={t("search")} />
      <p>好了 ✅</p>
      <span className="choice-mark data-checked:bg-system-accent" />
      <span className="text-sm text-text2">{t("search")}</span>
      <span className="text-row text-text">{t("search")}</span>
    </div>
  );
}
export const showToast = () => {};
