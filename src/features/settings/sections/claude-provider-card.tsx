import { format } from "date-fns"
import { LogInIcon, LogOutIcon, ShieldCheckIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import type {
  ClaudeStatus_Serialize as ClaudeStatus,
  ClaudeUsage_Serialize as ClaudeUsage,
  ClaudeUsageWindow_Serialize as ClaudeUsageWindow
} from "@/bindings"
import { commands } from "@/bindings"
import { ClaudeLogo } from "@/components/icons/claude-logo"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { describeError } from "@/lib/error-text"

function windowLabel(window: ClaudeUsageWindow, t: ReturnType<typeof useTranslation>["t"]): string {
  if (window.label !== null && window.label.trim() !== "") return window.label
  const minutes = window.windowDurationMins
  if (minutes === null) return t("usage.usage")
  if (minutes >= 24 * 60) return t("usage.windowDays", { count: Math.round(minutes / (24 * 60)) })
  return t("usage.windowHours", { count: Math.round(minutes / 60) })
}

function UsageRow({ window }: { window: ClaudeUsageWindow }) {
  const { t } = useTranslation()
  const used = Math.round(Math.min(100, Math.max(0, window.usedPercent)))
  const resets =
    window.resetsAt === null
      ? null
      : t("provider.claude.resets", { time: format(new Date(window.resetsAt * 1000), "yyyy/MM/dd HH:mm") })
  return (
    <div className="space-y-1.5">
      <div className="grid min-h-5 grid-cols-[4.5rem_minmax(0,1fr)_4.5rem] items-center gap-3">
        <span className="truncate text-xs text-muted-foreground">{windowLabel(window, t)}</span>
        <div
          className="h-2 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label={windowLabel(window, t)}
          aria-valuenow={used}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="h-full rounded-full bg-[var(--settings-accent)]" style={{ width: `${used}%` }} />
        </div>
        <span className="text-end text-xs tabular-nums text-muted-foreground">
          {t("provider.claude.usedPercent", { percent: used })}
        </span>
      </div>
      {resets !== null && <p className="pe-0 text-end text-[11px] text-muted-foreground">{resets}</p>}
    </div>
  )
}

/**
 * Claude Pro/Max subscription: the adapter opens Claude's consent page, keeps the token in the
 * application data directory and refreshes the subscription usage. The API key remains available
 * in the provider row below; the two are alternative credentials and the newer choice wins.
 */
export function ClaudeProviderCard({
  revision,
  busy = false,
  onApplied
}: {
  revision: number
  busy?: boolean
  onApplied?: () => void
}) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<ClaudeStatus>()
  const [usage, setUsage] = useState<ClaudeUsage | null>()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    commands.claudeStatus().then(
      (next) => {
        if (live) setStatus(next)
      },
      (cause: unknown) => {
        if (!live) return
        setStatus({ signedIn: false, email: null, plan: null })
        setError(describeError(cause))
      }
    )
    return () => {
      live = false
    }
  }, [revision])

  useEffect(() => {
    if (status?.signedIn !== true) {
      setUsage(null)
      return
    }
    let live = true
    setUsage(undefined)
    commands.claudeUsage().then(
      (next) => {
        if (live) setUsage(next)
      },
      () => {
        if (live) setUsage(null)
      }
    )
    return () => {
      live = false
    }
  }, [status?.signedIn, status?.email, status?.plan])

  const login = async (): Promise<void> => {
    setRunning(true)
    setError(null)
    try {
      const next = await commands.claudeLogin()
      setStatus(next)
      toast.success(t("provider.claude.loginSuccess"))
      onApplied?.()
    } catch (cause) {
      setError(describeError(cause))
      toast.error(t("provider.claude.loginFailed"))
    } finally {
      setRunning(false)
    }
  }

  const logout = async (): Promise<void> => {
    setRunning(true)
    setError(null)
    try {
      const next = await commands.claudeLogout()
      setStatus(next)
      setUsage(null)
      toast.success(t("provider.claude.logoutSuccess"))
      onApplied?.()
    } catch (cause) {
      setError(describeError(cause))
      toast.error(t("provider.claude.logoutFailed"))
    } finally {
      setRunning(false)
    }
  }

  return (
    <div
      className="@container/provider mb-3 space-y-4 rounded-xl border p-5"
      data-surface="provider"
      data-testid="claude-provider-card"
    >
      <div className="flex min-w-0 items-center gap-3">
        <ClaudeLogo className="size-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{t("provider.claude.title")}</h3>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{t("provider.claude.description")}</p>
        </div>
        {status?.signedIn === true && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
            <ShieldCheckIcon className="size-3" />
            {t("provider.claude.signedIn")}
          </span>
        )}
      </div>

      {status === undefined ? (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-4 w-48 motion-reduce:animate-none" />
          <Skeleton className="h-2 w-full rounded-full motion-reduce:animate-none" />
        </div>
      ) : status.signedIn ? (
        <div className="space-y-4 border-t pt-4">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm">{status.email ?? t("provider.claude.signedIn")}</p>
              {status.plan !== null && status.plan !== "" && (
                <p className="mt-0.5 text-xs text-muted-foreground">{status.plan}</p>
              )}
            </div>
            <Button size="sm" variant="outline" disabled={busy || running} onClick={() => void logout()}>
              {running ? <Spinner data-icon="inline-start" /> : <LogOutIcon className="size-4" />}
              {t("provider.claude.signOut")}
            </Button>
          </div>
          <div className="space-y-3">
            <p className="text-xs font-medium text-muted-foreground">{t("provider.claude.usageTitle")}</p>
            {usage === undefined ? (
              <div className="space-y-2" aria-busy="true">
                <Skeleton className="h-2 w-full rounded-full motion-reduce:animate-none" />
                <Skeleton className="h-2 w-full rounded-full motion-reduce:animate-none" />
              </div>
            ) : usage === null || usage.windows.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("provider.claude.usageUnavailable")}</p>
            ) : (
              usage.windows.map((window, index) => (
                <UsageRow key={`${window.label ?? "window"}:${window.windowDurationMins}:${index}`} window={window} />
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-xl text-xs leading-5 text-muted-foreground">
            {running ? t("provider.claude.waiting") : t("provider.claude.loginHint")}
          </p>
          <Button className="shrink-0" disabled={busy || running} aria-busy={running} onClick={() => void login()}>
            {running ? <Spinner data-icon="inline-start" /> : <LogInIcon className="size-4" />}
            {t("provider.claude.signIn")}
          </Button>
        </div>
      )}

      {error !== null && (
        <p role="alert" className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
