import { isTauri } from "@tauri-apps/api/core"
import { ActivityIcon, RefreshCwIcon } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { commands, type RuntimeDiagnostics } from "@/bindings"
import { Button } from "@/components/ui/button"

import { SettingRow, SettingsCard, SettingsNote } from "./shared"

function formatBytes(value: number): string {
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

export function DiagnosticsSection() {
  const { t } = useTranslation()
  const [data, setData] = useState<RuntimeDiagnostics | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    if (!isTauri()) return
    setBusy(true)
    try {
      setData(await commands.runtimeDiagnostics())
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
    </div>
  )
}
