import { isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { ExternalLinkIcon, LogOutIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { commands } from "@/bindings"
import { AntigravityLogo } from "@/components/icons/antigravity-logo"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { resetAntigravityModelSync, syncAntigravityModels } from "@/features/antigravity/model-sync"
import { type AntigravityUsage, groupAntigravityLimits } from "@/features/antigravity/usage"
import { describeError } from "@/lib/error-text"
import { openExternal } from "@/lib/open"
import { applyProvidersWhenIdle, loadProviders } from "@/lib/providers"

import { ComponentStatusPill } from "./component-card-parts"
import { SettingsCard } from "./shared"

type AccountIdentity = { email?: string; displayName?: string } | null
type AccountEvent =
  | { type: "ready"; authMethods?: Array<{ id?: string }> }
  | { type: "logged_in" | "logged_out"; account?: AccountIdentity }
  | { type: "profile"; readId?: string; account?: AccountIdentity }
  | { type: "account_hint"; account?: AccountIdentity }
  | { type: "usage"; readId?: string; usage?: AntigravityUsage }
  | {
      type: "models"
      readId?: string
      models?: Array<{ value?: string; label?: string }>
      current?: string | null
      error?: string
    }
  | { type: "error"; message?: string }

type Status = {
  installed: boolean
  signedIn: boolean
  authType: string | null
  accountEmail: string | null
  modelsKnown?: boolean
  inferenceBlocked?: boolean
  blockedReason?: string | null
}

const ANTIGRAVITY_USAGE_URL =
  "https://antigravity.google.com/remote?project=outside-of-project&settingsOpen=true&settingsScreen=General"
const USAGE_TIMEOUT_MS = 65_000
const USAGE_CACHE_KEY = "alwith.antigravity.usage.v1"

type UsageCache = { usage: AntigravityUsage; updatedAt: number }

function readUsageCache(): UsageCache | null {
  try {
    const raw = localStorage.getItem(USAGE_CACHE_KEY)
    if (raw === null) return null
    const value = JSON.parse(raw) as Partial<UsageCache>
    if (value.usage?.status !== "ready" || !Array.isArray(value.usage.limits)) return null
    if (typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt)) return null
    return { usage: value.usage, updatedAt: value.updatedAt }
  } catch {
    return null
  }
}

function writeUsageCache(usage: AntigravityUsage, updatedAt: number): void {
  if (usage.status !== "ready") return
  try {
    localStorage.setItem(USAGE_CACHE_KEY, JSON.stringify({ usage, updatedAt }))
  } catch {
    // Storage can be disabled; the live state still updates.
  }
}

function clearUsageCache(): void {
  try {
    localStorage.removeItem(USAGE_CACHE_KEY)
  } catch {
    // Ignore private-mode storage failures.
  }
}

function usageLimitLabel(label: string, t: (key: string) => string): string {
  if (/weekly/i.test(label)) return t("provider.geminiDemo.weeklyLimitRemaining")
  if (/five|5\s*hour/i.test(label)) return t("provider.geminiDemo.fiveHourLimitRemaining")
  return label
}

function accountFallback(method: string, t: (key: string) => string): string {
  if (method === "oauth-business") return t("provider.geminiDemo.accountBusiness")
  if (method === "oauth-personal") return t("provider.geminiDemo.accountPersonal")
  return t("provider.geminiDemo.accountValue")
}

function accountLabel(account: AccountIdentity, method: string, t: (key: string) => string): string {
  return account?.email ?? account?.displayName ?? accountFallback(method, t)
}

function formatDateTime(at: number, includeSeconds = false): string {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {})
  }).format(new Date(at))
}

/** Antigravity keeps the same provider and picker lifecycle as every other chat model. */
export function AntigravityPlanCard({ embedded = false }: { embedded?: boolean } = {}): ReactNode {
  const { t } = useTranslation()
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [authMethod, setAuthMethod] = useState("oauth-personal")
  const [account, setAccount] = useState<AccountIdentity>(null)
  const [profileBusy, setProfileBusy] = useState(false)
  const cachedUsage = useRef(readUsageCache())
  const [usage, setUsage] = useState<AntigravityUsage | null>(() => cachedUsage.current?.usage ?? null)
  const [usageBusy, setUsageBusy] = useState(false)
  const [recheckBusy, setRecheckBusy] = useState(false)
  const [usageUpdatedAt, setUsageUpdatedAt] = useState<number | null>(() => cachedUsage.current?.updatedAt ?? null)
  const statusRequest = useRef(0)
  const profileRead = useRef<string | null>(null)
  const usageRead = useRef<string | null>(null)
  const usageTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const autoReadUsage = useRef(false)
  const autoReadModels = useRef(false)
  const previousSignedIn = useRef<boolean | null>(null)

  const clearUsageTimer = useCallback((): void => {
    if (usageTimer.current === null) return
    clearTimeout(usageTimer.current)
    usageTimer.current = null
  }, [])

  const refreshStatus = useCallback(async (apply = false): Promise<void> => {
    const request = ++statusRequest.current
    const next = await commands.antigravityStatus()
    if (request !== statusRequest.current) return
    setStatus(next)
    setAccount(next.accountEmail === null ? null : { email: next.accountEmail })
    if (apply) await applyProvidersWhenIdle()
    else await loadProviders()
  }, [])

  const refreshAccount = useCallback(async () => {
    if (profileRead.current !== null || status?.signedIn !== true) return
    const readId = crypto.randomUUID()
    profileRead.current = readId
    setProfileBusy(true)
    try {
      await commands.antigravityStart()
      await commands.antigravitySend({ message: JSON.stringify({ type: "profile", readId }) })
    } catch (error) {
      profileRead.current = null
      setProfileBusy(false)
      toast.error(describeError(error))
    }
  }, [status?.signedIn])

  const readUsage = useCallback(async (): Promise<void> => {
    if (status?.signedIn !== true || usageRead.current !== null) return
    const readId = crypto.randomUUID()
    usageRead.current = readId
    setUsageBusy(true)
    clearUsageTimer()
    usageTimer.current = setTimeout(() => {
      if (usageRead.current !== readId) return
      usageRead.current = null
      setUsage((previous) => (previous?.status === "ready" ? previous : { status: "error" }))
    }, USAGE_TIMEOUT_MS)
    try {
      await commands.antigravityStart()
      await commands.antigravitySend({ message: JSON.stringify({ type: "usage", readId }) })
    } catch (error) {
      clearUsageTimer()
      usageRead.current = null
      setUsage((previous) => (previous?.status === "ready" ? previous : { status: "error" }))
      toast.error(describeError(error))
    }
  }, [clearUsageTimer, status?.signedIn])

  useEffect(() => {
    if (previousSignedIn.current === false && status?.signedIn === true) {
      resetAntigravityModelSync()
    }
    previousSignedIn.current = status?.signedIn ?? null
    if (status !== null && status.signedIn !== true) {
      autoReadUsage.current = false
      autoReadModels.current = false
      setUsage(null)
      setUsageUpdatedAt(null)
      clearUsageCache()
      return
    }
    if (status === null) return
    if (!autoReadUsage.current) {
      autoReadUsage.current = true
      void readUsage()
    }
    if (!autoReadModels.current) {
      autoReadModels.current = true
      // The helper deduplicates this with the startup read and keeps its six-hour throttle.
      // Opening Settings after login can therefore refresh a stale account cache without causing
      // an ACP process per render.
      void syncAntigravityModels()
    }
  }, [readUsage, status?.signedIn])

  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    const registered = listen<string>("antigravity:event", (event) => {
      let message: AccountEvent
      try {
        message = JSON.parse(event.payload) as AccountEvent
      } catch {
        return
      }
      if (message.type === "ready") {
        const oauth = message.authMethods?.find((method) => method.id?.startsWith("oauth"))?.id
        if (oauth !== undefined) setAuthMethod(oauth)
        setStatus((current) => ({
          installed: true,
          signedIn: current?.signedIn === true,
          authType: oauth ?? current?.authType ?? null,
          accountEmail: current?.accountEmail ?? null
        }))
        setBusy(false)
        void refreshStatus().catch((error: unknown) => toast.error(describeError(error)))
        return
      }
      if (message.type === "profile") {
        if (message.readId === undefined || message.readId !== profileRead.current) return
        profileRead.current = null
        setProfileBusy(false)
        setAccount(message.account ?? null)
        return
      }
      if (message.type === "usage") {
        if (message.readId === undefined || message.readId !== usageRead.current) return
        clearUsageTimer()
        usageRead.current = null
        setUsageBusy(false)
        const next = message.usage ?? { status: "error" as const }
        if (next.status === "ready") {
          setUsage(next)
          const at = Date.now()
          setUsageUpdatedAt(at)
          writeUsageCache(next, at)
        } else {
          // Keep the last successful snapshot on screen until a new one is actually available.
          setUsage((previous) => (previous?.status === "ready" ? previous : next))
        }
        return
      }
      if (message.type === "models") {
        // Startup detection can finish while this card is already open. Refresh from Rust so the
        // badge and quota section follow the same authoritative result as the model picker.
        void refreshStatus().catch(() => {})
        return
      }
      if (message.type === "account_hint") {
        if (message.account !== undefined) setAccount(message.account)
        return
      }
      if (message.type === "error") {
        setBusy(false)
        if (profileRead.current !== null) {
          profileRead.current = null
          setProfileBusy(false)
        }
        if (usageRead.current !== null) {
          clearUsageTimer()
          usageRead.current = null
          setUsageBusy(false)
          setUsage((previous) => (previous?.status === "ready" ? previous : { status: "error" }))
        }
        toast.error(message.message ?? t("provider.geminiDemo.routeBlocked"))
        return
      }
      setBusy(false)
      if (message.type === "logged_out") {
        resetAntigravityModelSync()
        profileRead.current = null
        setProfileBusy(false)
        setAccount(null)
      } else if (message.account !== undefined) {
        setAccount(message.account)
      }
      if (message.type === "logged_in") {
        resetAntigravityModelSync()
        void syncAntigravityModels(true)
      }
      void refreshStatus(true).catch((error: unknown) => toast.error(describeError(error)))
    })
    void refreshStatus().catch((error: unknown) => {
      if (!disposed) toast.error(describeError(error))
    })
    return () => {
      disposed = true
      clearUsageTimer()
      void registered.then((stop) => stop()).catch(() => {})
    }
  }, [clearUsageTimer, refreshStatus, t])

  const install = async (): Promise<void> => {
    setBusy(true)
    try {
      await commands.antigravityStart()
      await commands.antigravitySend({ message: JSON.stringify({ type: "initialize" }) })
    } catch (error) {
      setBusy(false)
      toast.error(describeError(error))
    }
  }

  const login = async (): Promise<void> => {
    setBusy(true)
    try {
      await commands.antigravityStart()
      await commands.antigravitySend({ message: JSON.stringify({ type: "initialize" }) })
      await commands.antigravitySend({ message: JSON.stringify({ type: "login", methodId: authMethod }) })
    } catch (error) {
      setBusy(false)
      toast.error(describeError(error))
    }
  }

  const signOut = async (): Promise<void> => {
    setBusy(true)
    try {
      await commands.antigravityStart()
      await commands.antigravitySend({ message: JSON.stringify({ type: "logout" }) })
    } catch (error) {
      setBusy(false)
      toast.error(describeError(error))
    }
  }

  const recheckEligibility = async (): Promise<void> => {
    if (recheckBusy) return
    setRecheckBusy(true)
    try {
      await commands.antigravityRecheck()
      resetAntigravityModelSync()
      await refreshStatus(true)
      void syncAntigravityModels(true)
    } catch (error) {
      toast.error(describeError(error))
    } finally {
      setRecheckBusy(false)
    }
  }

  const signedIn = status?.signedIn === true
  const installed = status?.installed === true
  const inferenceBlocked = status?.inferenceBlocked === true
  const label =
    status === null
      ? t("provider.geminiDemo.statusInstalling")
      : inferenceBlocked
        ? t("provider.geminiDemo.statusBlocked")
        : signedIn
          ? t("provider.geminiDemo.statusReady")
          : installed
            ? t("provider.geminiDemo.statusSignedOut")
            : t("provider.geminiDemo.statusNotInstalled")

  const groupedLimits = usage?.status === "ready" ? groupAntigravityLimits(usage.limits) : []
  // The quota read is network-bound and used to leave the section absent until `status` arrived,
  // even when a previous successful snapshot was already in localStorage. Paint that snapshot
  // immediately; the live read below replaces it when the account answers.
  const cachedQuotaVisible = status === null && usage?.status === "ready"
  const showQuota = signedIn || cachedQuotaVisible

  const panel = (
    <div className="overflow-hidden rounded-xl border border-border/70">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">
              {signedIn
                ? t("provider.geminiDemo.account")
                : installed
                  ? t("provider.geminiDemo.accountMissing")
                  : t("provider.geminiDemo.installTitle")}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {signedIn
                ? accountLabel(account, authMethod, t)
                : installed
                  ? t("provider.geminiDemo.loginDescription")
                  : t("provider.geminiDemo.installDescription")}
            </p>
          </div>
        </div>
        {signedIn ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              className="size-8"
              title={t("provider.geminiDemo.refreshAccount")}
              disabled={profileBusy}
              onClick={() => void refreshAccount()}
            >
              {profileBusy ? <Spinner /> : <RefreshCwIcon className="size-3.5" />}
            </Button>
            <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => void signOut()}>
              {busy ? <Spinner data-icon="inline-start" /> : <LogOutIcon className="size-3.5" />}
              {t("connection.signOut")}
            </Button>
          </div>
        ) : (
          <Button
            size="sm"
            className="h-8 shrink-0"
            disabled={busy}
            onClick={() => void (installed ? login() : install())}
          >
            {busy && <Spinner data-icon="inline-start" />}
            {installed ? t("provider.geminiDemo.loginAction") : t("provider.geminiDemo.installAction")}
          </Button>
        )}
      </div>
      {signedIn && inferenceBlocked && (
        <div
          className="border-t border-amber-500/20 bg-amber-500/[0.06] px-4 py-3.5"
          role="status"
          data-testid="antigravity-inference-blocked"
        >
          <div className="flex flex-wrap items-start gap-3">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{t("provider.geminiDemo.blockedTitle")}</p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                {t("provider.geminiDemo.blockedDescription")}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-8 shrink-0"
              disabled={recheckBusy}
              onClick={() => void recheckEligibility()}
            >
              {recheckBusy ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon className="size-3.5" />}
              {t("provider.geminiDemo.recheckAction")}
            </Button>
          </div>
        </div>
      )}
      {showQuota && (
        <div className="border-t border-border/60 bg-muted/15 px-4 py-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{t("provider.geminiDemo.quota")}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{t("provider.geminiDemo.quotaDescription")}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                disabled={usageBusy || !signedIn}
                onClick={() => void readUsage()}
              >
                <RefreshCwIcon className={usageBusy ? "size-3.5 animate-spin" : "size-3.5"} />
                {t("provider.geminiDemo.refreshQuota")}
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="size-8"
                title={t("provider.geminiDemo.openUsage")}
                aria-label={t("provider.geminiDemo.openUsage")}
                onClick={() =>
                  void openExternal(ANTIGRAVITY_USAGE_URL).catch((error: unknown) => toast.error(describeError(error)))
                }
              >
                <ExternalLinkIcon className="size-3.5" />
              </Button>
            </div>
          </div>
          {usage?.status === "ready" ? (
            <div className="mt-3 space-y-3">
              {groupedLimits.map(([group, limits]) => (
                <div key={group || "all"} className="space-y-3">
                  {group !== "" && (
                    <p className="text-[11px] font-medium tracking-wide text-muted-foreground">{group}</p>
                  )}
                  {limits.map((limit, index) => {
                    const percent = "remainingPercent" in limit ? limit.remainingPercent : null
                    return (
                      <div key={`${group}:${limit.label}:${index}`} className="space-y-1.5">
                        <div className="flex items-center justify-between gap-3 text-sm">
                          <span className="truncate font-medium">{usageLimitLabel(limit.label, t)}</span>
                          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                            {percent !== null
                              ? t("provider.geminiDemo.remainingPercent", { percent })
                              : t("provider.geminiDemo.remainingUnits", {
                                  amount: "remainingUnits" in limit ? limit.remainingUnits : 0
                                })}
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-foreground/70 transition-[width]"
                            style={{ width: `${percent ?? 100}%` }}
                          />
                        </div>
                        {limit.resetsAt !== null && (
                          <p className="text-[11px] text-muted-foreground">
                            {t("provider.geminiDemo.resetsAt", { time: formatDateTime(limit.resetsAt) })}
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
              {usageUpdatedAt !== null && (
                <p className="text-[11px] text-muted-foreground">
                  {t("provider.geminiDemo.updatedAt", { time: formatDateTime(usageUpdatedAt, true) })}
                </p>
              )}
            </div>
          ) : usage?.status === "error" ? (
            <p className="mt-3 text-xs text-destructive" role="status">
              {t("provider.geminiDemo.quotaError")}
            </p>
          ) : usage?.status === "unavailable" ? (
            <p className="mt-3 text-xs text-muted-foreground" role="status">
              {t("provider.geminiDemo.quotaUnavailable")}
            </p>
          ) : usageBusy ? (
            <p className="mt-3 text-xs text-muted-foreground" role="status">
              {t("provider.geminiDemo.loadingQuota")}
            </p>
          ) : null}
        </div>
      )}
    </div>
  )

  if (embedded) return panel

  return (
    <SettingsCard
      title={t("provider.geminiDemo.title")}
      icon={<AntigravityLogo className="size-4 text-foreground" />}
      action={<ComponentStatusPill ok={signedIn && !inferenceBlocked} busy={busy || status === null} label={label} />}
    >
      {panel}
    </SettingsCard>
  )
}
