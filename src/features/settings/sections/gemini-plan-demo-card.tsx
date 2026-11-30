import { isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { ExternalLinkIcon, LogOutIcon, RefreshCwIcon } from "lucide-react"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { commands } from "@/bindings"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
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
  | { type: "error"; message?: string }

type Status = { installed: boolean; signedIn: boolean; authType: string | null; accountEmail: string | null }

const GEMINI_USAGE_URL = "https://gemini.google.com/usage"

function accountFallback(method: string, t: (key: string) => string): string {
  if (method === "oauth-business") return t("provider.geminiDemo.accountBusiness")
  if (method === "oauth-personal") return t("provider.geminiDemo.accountPersonal")
  return t("provider.geminiDemo.accountValue")
}

function accountLabel(account: AccountIdentity, method: string, t: (key: string) => string): string {
  return account?.email ?? account?.displayName ?? accountFallback(method, t)
}

/** Gemini keeps the same provider and picker lifecycle as every other chat model. */
export function GeminiPlanDemoCard(): ReactNode {
  const { t } = useTranslation()
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [authMethod, setAuthMethod] = useState("oauth-personal")
  const [account, setAccount] = useState<AccountIdentity>(null)
  const [profileBusy, setProfileBusy] = useState(false)
  const statusRequest = useRef(0)
  const profileRead = useRef<string | null>(null)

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
        setStatus((current) => ({ installed: true, signedIn: current?.signedIn === true, authType: oauth ?? current?.authType ?? null, accountEmail: current?.accountEmail ?? null }))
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
        toast.error(message.message ?? t("provider.geminiDemo.routeBlocked"))
        return
      }
      setBusy(false)
      if (message.type === "logged_out") {
        profileRead.current = null
        setProfileBusy(false)
        setAccount(null)
      } else if (message.account !== undefined) {
        setAccount(message.account)
      }
      void refreshStatus(true).catch((error: unknown) => toast.error(describeError(error)))
    })
    void refreshStatus().catch((error: unknown) => {
      if (!disposed) toast.error(describeError(error))
    })
    return () => {
      disposed = true
      void registered.then((stop) => stop()).catch(() => {})
    }
  }, [refreshStatus, t])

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

  const signedIn = status?.signedIn === true
  const installed = status?.installed === true
  const label = status === null
    ? t("provider.geminiDemo.statusInstalling")
    : signedIn
      ? t("provider.geminiDemo.statusReady")
      : installed
        ? t("provider.geminiDemo.statusSignedOut")
        : t("provider.geminiDemo.statusNotInstalled")

  return (
    <SettingsCard title="Gemini" action={<ComponentStatusPill ok={signedIn} busy={busy || status === null} label={label} />}>
      <div className="overflow-hidden rounded-xl border border-border/70">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{signedIn ? t("provider.geminiDemo.account") : installed ? t("provider.geminiDemo.accountMissing") : t("provider.geminiDemo.installTitle")}</p>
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
              <Button size="icon" variant="ghost" className="size-8" title={t("provider.geminiDemo.refreshAccount")} disabled={profileBusy} onClick={() => void refreshAccount()}>
                {profileBusy ? <Spinner /> : <RefreshCwIcon className="size-3.5" />}
              </Button>
              <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => void signOut()}>
                {busy ? <Spinner data-icon="inline-start" /> : <LogOutIcon className="size-3.5" />}{t("connection.signOut")}
              </Button>
            </div>
          ) : (
            <Button size="sm" className="h-8 shrink-0" disabled={busy} onClick={() => void (installed ? login() : install())}>
              {busy && <Spinner data-icon="inline-start" />}{installed ? t("provider.geminiDemo.loginAction") : t("provider.geminiDemo.installAction")}
            </Button>
          )}
        </div>
        {signedIn && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 bg-muted/15 px-4 py-3.5">
            <div><p className="text-sm font-medium text-foreground">{t("provider.geminiDemo.quota")}</p><p className="mt-0.5 text-xs text-muted-foreground">{t("provider.geminiDemo.quotaDescription")}</p></div>
            <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={() => void openExternal(GEMINI_USAGE_URL).catch((error: unknown) => toast.error(describeError(error)))}>
              <ExternalLinkIcon className="size-3.5" />{t("provider.geminiDemo.openUsage")}
            </Button>
          </div>
        )}
      </div>
    </SettingsCard>
  )
}
