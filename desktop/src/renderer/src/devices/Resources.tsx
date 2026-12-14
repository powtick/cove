import { resourceThresholdsFor } from "../data/device-web";
import { useT } from "../i18n";
import { type Level, levelOf, percents, type Usage, uptimeText } from "../shared";

/*
 * A device's CPU, memory and disk (foundations §Colors “Three-tier resource usage colors”): each graphic and its percent take
 * the tier's colour (below warn `resLow`, from warn `resMid`, from critical `err`), the labels stay
 * neutral. CPU draws one small bar per core, each in its own tier; its percent is the average.
 */

const FILL: Record<Level, string> = { ok: "bg-res-low", warn: "bg-res-mid", critical: "bg-err" };
const TEXT: Record<Level, string> = { ok: "text-res-low", warn: "text-res-mid", critical: "text-err" };

/** One core per small upright bar, filled from the bottom. */
function CoreBars({ cores, tier }: { cores: readonly number[]; tier: (n: number) => Level }) {
  return (
    <span className="flex h-icon-sm min-w-0 flex-1 items-end gap-px overflow-hidden" aria-hidden="true">
      {cores.map((n, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a core is its place in the list
        <span key={i} className="flex h-full w-dot min-w-0 items-end overflow-hidden rounded-tag bg-fill2">
          <span className={`block w-full ${FILL[tier(n)]}`} style={{ height: `${Math.max(n, 4)}%` }} />
        </span>
      ))}
    </span>
  );
}

/** A used / total bar. */
function Bar({ percent, tier }: { percent: number; tier: Level }) {
  return (
    <span className="block h-dot min-w-0 flex-1 overflow-hidden rounded-pill bg-fill2" aria-hidden="true">
      <span className={`block h-full rounded-pill ${FILL[tier]}`} style={{ width: `${percent}%` }} />
    </span>
  );
}

function useMeters(domain: string, usage: Usage) {
  const t = useT();
  const thresholds = resourceThresholdsFor(domain);
  const tier = (n: number) => levelOf(n, thresholds);
  const p = percents(usage);
  const cores = p.cores.length > 0 ? p.cores : [p.cpu];
  const gb = (pair: readonly number[]) => t("devices.ofGb", { used: pair[0] ?? 0, total: pair[1] ?? 0 });
  const free = usage.disk_free ?? (usage.disk ? Math.round(((usage.disk[1] ?? 0) - (usage.disk[0] ?? 0)) * 10) / 10 : 0);
  return {
    tier,
    cores,
    rows: [
      {
        key: "cpu",
        label: t("devices.cpu"),
        percent: p.cpu,
        detail: usage.load ? t("devices.cpuDetail", { n: cores.length, load: usage.load[0] }) : t("devices.cores", { n: cores.length }),
      },
      { key: "memory", label: t("devices.memory"), percent: p.memory, detail: gb(usage.memory) },
      ...(usage.disk && p.disk !== null ? [{ key: "disk", label: t("devices.disk"), percent: p.disk, detail: `${gb(usage.disk)} · ${t("devices.diskFree", { free })}` }] : []),
    ],
  };
}

/**
 * The three rows on a node's card: label, graphic, percent (tabular digits); pointing at a row tells the
 * rest (cores and load, GB used, disk free).
 */
export function CardResources({ domain, usage }: { domain: string; usage: Usage }) {
  const t = useT();
  const m = useMeters(domain, usage);
  return (
    <span className="res-grid text-caption" data-usage>
      {m.rows.map((r) => (
        <span key={r.key} className="contents" data-res-metric={r.key} data-res-tier={m.tier(r.percent)}>
          <span className="text-text2" title={r.detail}>
            {r.label}
          </span>
          <span className="flex min-w-0 items-center" title={r.detail}>
            {r.key === "cpu" ? <CoreBars cores={m.cores} tier={m.tier} /> : <Bar percent={r.percent} tier={m.tier(r.percent)} />}
          </span>
          <span className={`text-right tabular-nums ${TEXT[m.tier(r.percent)]}`} title={r.detail}>
            {t("devices.percent", { n: r.percent })}
          </span>
        </span>
      ))}
    </span>
  );
}

/**
 * The status card at the top of a drawer's first layer, the only place in the drawer with the device's
 * resources: CPU large with its cores and load and a bar per core, memory and disk bars with what is used,
 * and how long it has been up. A hub's card is its device's, with the device's name on it.
 */
export function StatusCard({ domain, usage, name }: { domain: string; usage: Usage; name?: string | undefined }) {
  const t = useT();
  const m = useMeters(domain, usage);
  const [cpu, ...rest] = m.rows;
  if (!cpu) return null;
  return (
    <section data-status-card className="flex flex-col gap-1 rounded-card bg-surface px-2 py-1 shadow-raised">
      {name && <span className="truncate text-small font-semibold text-text2">{name}</span>}
      <span className="flex items-baseline gap-1" data-res-metric="cpu" data-res-tier={m.tier(cpu.percent)}>
        <span className="text-small text-text2">{cpu.label}</span>
        <span className={`text-title tabular-nums ${TEXT[m.tier(cpu.percent)]}`}>{t("devices.percent", { n: cpu.percent })}</span>
        <span className="min-w-0 flex-1 truncate text-right text-caption text-text2">{cpu.detail}</span>
      </span>
      <span className="flex">
        <CoreBars cores={m.cores} tier={m.tier} />
      </span>
      {rest.map((r) => (
        <span key={r.key} className="flex flex-col gap-tight pt-tight" data-res-metric={r.key} data-res-tier={m.tier(r.percent)}>
          <span className="flex items-baseline gap-1 text-small">
            <span className="text-text2">{r.label}</span>
            <span className={`tabular-nums ${TEXT[m.tier(r.percent)]}`}>{t("devices.percent", { n: r.percent })}</span>
            <span className="min-w-0 flex-1 truncate text-right text-caption text-text2 tabular-nums">{r.detail}</span>
          </span>
          <span className="flex">
            <Bar percent={r.percent} tier={m.tier(r.percent)} />
          </span>
        </span>
      ))}
      {usage.uptime_s !== undefined && <span className="pt-tight text-caption text-text2">{uptimeText(usage.uptime_s, t)}</span>}
    </section>
  );
}
