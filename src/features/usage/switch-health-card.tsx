import { EraserIcon } from "lucide-react"
import { useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { clearSwitchMetrics, subscribeSwitchMetrics, switchMetrics } from "@/lib/switch-metrics"

function percent(value: number): string {
  if (!Number.isFinite(value)) return "—"
  return `${(value * 100).toFixed(value === 1 ? 0 : 1)}%`
}

/** A small local health card beside the usage ledger; it never uploads anything. */
export function SwitchHealthCard() {
  const { t } = useTranslation()
  const metrics = useSyncExternalStore(subscribeSwitchMetrics, switchMetrics, switchMetrics)
  const since = Date.now() - 30 * 24 * 60 * 60 * 1000
  const switches = metrics.switches.filter((entry) => entry.at >= since)
  const applied = switches.filter((entry) => entry.outcome === "applied").length
  const parked = switches.filter((entry) => entry.outcome === "parked").length
  const failed = switches.filter((entry) => entry.outcome === "failed").length
  const total = applied + parked + failed
  const retries = metrics.retries.filter((entry) => entry.at >= since)
  const retryAttempts = retries.filter((entry) => entry.kind === "retrying").length
  const stalls = retries.filter((entry) => entry.kind === "stalled").length
  const averageMs =
    switches.length === 0 ? 0 : Math.round(switches.reduce((sum, entry) => sum + entry.durationMs, 0) / switches.length)
  const providers = new Map<string, number>()
  for (const entry of retries) providers.set(entry.provider, (providers.get(entry.provider) ?? 0) + 1)
  const topProvider = [...providers.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null
  const empty = total === 0 && retries.length === 0

  return (
    <section
      data-switch-health=""
      className="mb-4 rounded-xl border border-[color-mix(in_oklab,var(--border)_78%,transparent)] bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium">{t("settings.switchHealthTitle")}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{t("settings.switchHealthDesc")}</p>
        </div>
        <Button type="button" variant="ghost" size="sm" disabled={empty} onClick={() => clearSwitchMetrics()}>
          <EraserIcon className="size-3.5" aria-hidden="true" />
          {t("settings.switchHealthClear")}
        </Button>
      </div>
      {empty ? (
        <p className="mt-3 text-xs text-muted-foreground">{t("settings.switchHealthEmpty")}</p>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div className="rounded-lg bg-muted/40 px-3 py-2">
            <div className="text-muted-foreground">{t("settings.switchHealthSuccess")}</div>
            <div className="mt-0.5 text-base font-medium tabular-nums">{percent(total === 0 ? 0 : (applied + parked) / total)}</div>
            <div className="mt-0.5 text-[10px] text-muted-foreground">
              {applied} / {parked} / {failed}
            </div>
          </div>
          <div className="rounded-lg bg-muted/40 px-3 py-2">
            <div className="text-muted-foreground">{t("settings.switchHealthLatency")}</div>
            <div className="mt-0.5 text-base font-medium tabular-nums">{averageMs} ms</div>
          </div>
          <div className="rounded-lg bg-muted/40 px-3 py-2">
            <div className="text-muted-foreground">{t("settings.switchHealthRetries")}</div>
            <div className="mt-0.5 text-base font-medium tabular-nums">
              {retryAttempts} / {stalls}
            </div>
            <div className="mt-0.5 text-[10px] text-muted-foreground">{t("settings.switchHealthRetriesHint")}</div>
          </div>
          <div className="rounded-lg bg-muted/40 px-3 py-2">
            <div className="text-muted-foreground">{t("settings.switchHealthProvider")}</div>
            <div className="mt-0.5 truncate text-base font-medium">{topProvider ?? "—"}</div>
          </div>
        </div>
      )}
    </section>
  )
}
