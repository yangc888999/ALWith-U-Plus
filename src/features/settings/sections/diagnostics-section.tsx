import { isTauri } from "@tauri-apps/api/core"
import { ActivityIcon, RefreshCwIcon, ToggleLeftIcon } from "lucide-react"
import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { commands, type RepairAuditEntry, type RuntimeDiagnostics } from "@/bindings"
import { SwitchHealthCard } from "@/features/usage/switch-health-card"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import {
  type FeatureFlag,
  featureFlags,
  setFeatureFlag,
  subscribeFeatureFlags
} from "@/lib/feature-flags"

import { SettingRow, SettingsCard, SettingsNote } from "./shared"

function formatBytes(value: number): string {
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

export function DiagnosticsSection() {
  const { t } = useTranslation()
  const [data, setData] = useState<RuntimeDiagnostics | null>(null)
  const [audit, setAudit] = useState<RepairAuditEntry[]>([])
  const [busy, setBusy] = useState(false)
  const flags = useSyncExternalStore(subscribeFeatureFlags, featureFlags, featureFlags)

  const refresh = useCallback(async () => {
    if (!isTauri()) return
    setBusy(true)
    try {
      const [diagnostics, repairs] = await Promise.all([commands.runtimeDiagnostics(), commands.repairAuditReport()])
      setData(diagnostics)
      setAudit(repairs)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return (
    <div className="flex flex-col gap-4">
      <SettingsCard
        title={t("settings.diagnosticsRuntime")}
        desc={t("settings.diagnosticsRuntimeDesc")}
        icon={<ActivityIcon className="size-4" aria-hidden="true" />}
        action={
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>
            <RefreshCwIcon className={busy ? "size-3.5 animate-spin" : "size-3.5"} />
            {t("settings.diagnosticsRefresh")}
          </Button>
        }
      >
        <div className="grid gap-1 sm:grid-cols-2">
          <SettingRow title={t("settings.diagnosticsEngine")}>
            {data === null
              ? "—"
              : data.engineOnline
                ? t("settings.diagnosticsOnline")
                : t("settings.diagnosticsOffline")}
          </SettingRow>
          <SettingRow title={t("settings.diagnosticsRuntimeProcesses")}>
            {data === null ? "—" : `${data.runtimeProcesses} · ${formatBytes(data.runtimeRssBytes)}`}
          </SettingRow>
          <SettingRow title={t("settings.diagnosticsCodexProcesses")}>
            {data === null ? "—" : `${data.codexProcesses} · ${formatBytes(data.codexRssBytes)}`}
          </SettingRow>
          <SettingRow title={t("settings.diagnosticsSampledAt")}>
            {data === null ? "—" : new Date().toLocaleTimeString()}
          </SettingRow>
        </div>
        <SettingsNote>{t("settings.diagnosticsNote")}</SettingsNote>
      </SettingsCard>
      <SwitchHealthCard />
      {flags.repairAudit && (
        <SettingsCard
          title={t("settings.repairAuditTitle")}
          desc={t("settings.repairAuditDesc")}
          icon={<ActivityIcon className="size-4" aria-hidden="true" />}
        >
          {audit.length === 0 ? (
            <SettingsNote>{t("settings.repairAuditEmpty")}</SettingsNote>
          ) : (
            <div className="flex flex-col gap-1.5">
              {audit.slice(0, 5).map((entry) => (
                <div
                  key={`${entry.at}:${entry.sessionId}`}
                  className="rounded-md border border-[color-mix(in_oklab,var(--border)_70%,transparent)] px-2.5 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{entry.sessionId}</span>
                    <span className="text-muted-foreground">{new Date(entry.at * 1000).toLocaleString()}</span>
                  </div>
                  <div className="mt-1 text-muted-foreground">
                    {t("settings.repairAuditDetail", {
                      reasoning: entry.removedReasoning,
                      malformed: entry.malformedLines
                    })}
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-muted-foreground" title={entry.rollout}>
                    {entry.rollout}
                  </div>
                </div>
              ))}
            </div>
          )}
        </SettingsCard>
      )}
      <SettingsCard
        title={t("settings.featureFlagsTitle")}
        desc={t("settings.featureFlagsDesc")}
        icon={<ToggleLeftIcon className="size-4" aria-hidden="true" />}
      >
        {FLAGS.map((flag) => (
          <SettingRow key={flag} title={t(`settings.featureFlags.${flag}`)} desc={t(`settings.featureFlags.${flag}Desc`)}>
            <div className="flex justify-end">
              <Switch
                aria-label={t(`settings.featureFlags.${flag}`)}
                checked={flags[flag]}
                onCheckedChange={(value) => setFeatureFlag(flag, value)}
              />
            </div>
          </SettingRow>
        ))}
      </SettingsCard>
    </div>
  )
}

const FLAGS: FeatureFlag[] = [
  "crossVendorSwitch",
  "observability",
  "repairAudit"
]
