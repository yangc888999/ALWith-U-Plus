import { isTauri } from "@tauri-apps/api/core"
import { ExternalLinkIcon, ShieldAlertIcon, ShieldCheckIcon, ShieldIcon } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { type OperationPermissionStatus, commands } from "@/bindings"
import { Button } from "@/components/ui/button"
import { isMac } from "@/lib/platform"
import { cn } from "@/lib/utils"

import { SettingsCard } from "./shared"

type PermissionRow = { id: string; label: string; settingsUrl?: string }

const ROWS: PermissionRow[] = [
  { id: "fullDiskAccess", label: "FullDisk" },
  { id: "screenRecording", label: "ScreenRecording" },
  { id: "accessibility", label: "Accessibility" },
  { id: "microphone", label: "Microphone" },
  {
    id: "automation",
    label: "Automation",
    settingsUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
  },
  {
    id: "notifications",
    label: "Notifications",
    settingsUrl: "x-apple.systempreferences:com.apple.preference.notifications"
  }
]

export function OperationPermissionCenter() {
  const { t } = useTranslation()
  const title = t("computer.permissionCenterTitle")
  const [statuses, setStatuses] = useState<OperationPermissionStatus[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [readError, setReadError] = useState(false)

  const load = useCallback((): void => {
    if (!isTauri() || !isMac()) return
    void commands.permissionsCenterStatus().then((next) => {
      setStatuses(next)
      setReadError(next.length === 0)
    }).catch(() => {
      setStatuses([])
      setReadError(true)
    })
  }, [])

  useEffect(() => {
    load()
    window.addEventListener("focus", load)
    return () => window.removeEventListener("focus", load)
  }, [load])

  const request = (row: PermissionRow, state: string): void => {
    if (!isTauri() || !isMac()) return
    setBusy(row.id)
    const action = row.settingsUrl !== undefined
      ? commands.permissionsCenterOpenUrl({ url: row.settingsUrl })
      : state === "notDetermined" && row.id !== "fullDiskAccess"
        ? commands.permissionsCenterRequest({ permission: row.id })
        : commands.permissionsCenterOpenSettings({ permission: row.id })
    void action.then(load)
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(null))
  }

  return (
    <SettingsCard title={title} icon={<ShieldIcon className="size-4" />}>
      <div>
        <ul role="list" aria-label={title} className="divide-y divide-border/70">
          {ROWS.map((row) => {
            const observed = statuses.find((status) => status.id === row.id)
            const state = row.id === "automation" ? "settingsOnly" : (observed?.state ?? "unavailable")
            const granted = row.id !== "automation" && observed?.granted === true
            const unknown = state === "settingsOnly" || state === "unavailable"
            const badge = granted ? "authorized" : unknown ? state : "notAuthorized"
            const ink = granted
              ? "text-emerald-700 dark:text-emerald-400"
              : unknown ? "text-muted-foreground" : "text-amber-800 dark:text-amber-300"
            const badgeBackground = granted ? "bg-emerald-500/15" : unknown ? "bg-muted" : "bg-amber-500/15"
            const Icon = granted ? ShieldCheckIcon : unknown ? ShieldIcon : ShieldAlertIcon
            const label = t(`computer.permissionCenter${row.label}`)
            return (
              <li
                key={row.id}
                data-permission={row.id}
                className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2.5 py-2.5 first:pt-0 last:pb-0"
              >
                <span className={cn("grid size-6 place-items-center rounded-md", badgeBackground, ink)} aria-hidden="true">
                  <Icon className="size-4" />
                </span>
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                  <div className="min-w-0 flex-1 basis-44">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-foreground">{label}</span>
                      <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] leading-none", badgeBackground, ink)}>
                        {t(`computer.permissionCenterState.${badge}`)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                      {t(`computer.permissionCenter${row.label}Desc`)}
                    </p>
                  </div>
                  {!granted && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="ms-auto h-8 shrink-0 gap-1.5 px-2 text-xs"
                      title={label}
                      disabled={busy !== null}
                      onClick={() => request(row, state)}
                    >
                      {t(unknown ? "computer.permissionCenterCheck" : "computer.permissionCenterOpen")}
                      <ExternalLinkIcon className="size-3" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
        {readError && (
          <Button variant="ghost" size="sm" className="my-2" onClick={load}>{t("computer.permissionCenterRecheck")}</Button>
        )}
      </div>
    </SettingsCard>
  )
}
