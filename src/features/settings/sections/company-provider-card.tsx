import { Building2, RefreshCwIcon } from "lucide-react"
import { useState, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useEnterpriseLogin } from "@/features/auth/use-enterprise-login"
import { companyModelReasoningSnapshot, subscribeCompanyModelReasoning } from "@/lib/company-model-config"
import { companyModelLabel, setCompanyModelDisplayName, useCompanyModelDisplayName } from "@/lib/company-display-name"
import { describeError } from "@/lib/error-text"
import { applyProvidersWhenIdle, loadProviders, type CustomProvider } from "@/lib/providers"
import { openSettingsWindow } from "@/lib/window-manager"

import { ComponentStatusPill } from "./component-card-parts"
import { CompanyReasoningRow } from "./company-reasoning-row"
import { SettingRow, SettingsCard, SettingsDetails } from "./shared"

/** The tab id the company provider uses while no account has issued one yet. */
export const COMPANY_PROVIDER_TAB = "__company__"

/**
 * The company channel as a first-class provider card.
 *
 * It is not a custom provider the user fills in: the account issues the gateway, the key and the
 * model list, so the card shows state instead of inputs. Sign-in is read from the enterprise
 * renewal, NOT from the provider list: the cached provider survives offline and outlives an
 * expired token, so "a provider exists" used to keep showing 已登录 after the login had dropped.
 * The only editable part is the default thinking level, a property of the models below it.
 *
 * Layout follows the DeepSeek provider card: a titled card, a collapsible connection section and
 * a compact model table. The company account owns the rows; only the display name and default
 * thinking level are local preferences.
 */
export function CompanyProviderCard({ provider }: { provider: CustomProvider | null }) {
  const { t } = useTranslation()
  const login = useEnterpriseLogin()
  const displayName = useCompanyModelDisplayName()
  /** null until the user types, so 保存 can drop back to the stored value after a save. */
  const [draft, setDraft] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const reasoning = useSyncExternalStore(
    subscribeCompanyModelReasoning,
    companyModelReasoningSnapshot,
    companyModelReasoningSnapshot
  )
  const name = companyModelLabel(provider?.name?.trim() || t("provider.companyName"))
  const models = provider?.models ?? []
  // The name is a form field with a button, not a live-typing broadcast: every keystroke used to
  // rewrite the channel name in the sidebar, the picker and the model table at once. A save makes
  // the change one deliberate act, which is also how the other cards behave (see 保存配置).
  const pendingName = draft ?? displayName
  const nameDirty = pendingName.trim() !== displayName
  const saveName = (): void => {
    if (!nameDirty) return
    setCompanyModelDisplayName(pendingName)
    setDraft(null)
    toast.success(t("provider.companyDisplayNameSaved"))
  }

  // The native layer owns the gateway session and is the only judge (see `enterpriseSignedIn`).
  // The account service used to be consulted as a second opinion, and its stale record — it does
  // not learn about a gateway login — is what kept saying 未登录 while the models worked.
  const signedIn = login.authorized
  const needsLogin = !login.checking && !signedIn
  const expired = login.renewal !== null && (login.renewal.requires_login || login.renewal.error !== null)

  const state = login.checking
    ? t("provider.companyChecking")
    : signedIn
      ? login.email === null
        ? t("provider.companySignedIn")
        : t("provider.companySignedInAs", { email: login.email })
      : expired
        ? t("provider.companyExpired")
        : login.error
          ? t("provider.companyUnknown")
          : t("provider.companySignedOut")
  const shortState = login.checking
    ? t("provider.companyStatusChecking")
    : signedIn
      ? t("provider.companyStatusReady")
      : expired
        ? t("provider.companyStatusExpired")
        : t("provider.companyStatusSignedOut")

  const refreshModels = async (): Promise<void> => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await applyProvidersWhenIdle()
      await loadProviders()
      toast.success(t("provider.companyModelsRefreshed"))
    } catch (error) {
      toast.error(describeError(error))
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <SettingsCard
      title={name}
      desc={t("provider.companyModelsHint", { count: models.length })}
      icon={<Building2 className="size-4 shrink-0" />}
      action={<ComponentStatusPill ok={signedIn} busy={login.checking} label={shortState} />}
    >
      <div className="space-y-4" data-testid="company-provider-card" data-surface="card">
        <SettingsDetails summary={t("provider.companyConnection")} open={needsLogin}>
          <SettingRow
            title={t("provider.companyAccount")}
            desc={<span data-testid="company-provider-state">{state}</span>}
          >
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button variant="outline" size="sm" disabled={refreshing} onClick={() => void refreshModels()}>
                {refreshing ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon className="size-3.5" />}
                {t("provider.companyRefresh")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void openSettingsWindow("account")}>
                {t("provider.companyOpenAccount")}
              </Button>
              {needsLogin && (
                <Button size="sm" onClick={() => void openSettingsWindow("account")}>
                  {t(expired ? "provider.companyRelogin" : "provider.companyLogin")}
                </Button>
              )}
            </div>
          </SettingRow>
          <p className="mt-3 text-xs leading-5 text-muted-foreground">
            {login.error ? t("provider.companyUnknownHint") : expired ? t("provider.companyExpiredHint") : t("provider.companyHint")}
          </p>
        </SettingsDetails>

        {needsLogin ? (
          <p className="text-xs leading-5 text-muted-foreground">{t("provider.companySignedOutHint")}</p>
        ) : (
          <>
            <section className="space-y-3" aria-labelledby="company-models">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="company-models" className="text-sm font-medium">
                  {t("provider.companyModels")}
                  <span className="ms-2 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground tabular-nums">
                    {models.length}
                  </span>
                </h3>
                <Button variant="outline" size="sm" disabled={refreshing} onClick={() => void refreshModels()}>
                  {refreshing ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon className="size-3.5" />}
                  {t("provider.syncModels")}
                </Button>
              </div>
              <div className="overflow-hidden rounded-xl border border-border/60">
                <div className="hidden items-center gap-3 border-b border-border/50 px-3 py-2 text-[11px] font-medium text-muted-foreground @min-[34rem]/settings-card:grid @min-[34rem]/settings-card:grid-cols-[minmax(0,1fr)_7rem_5rem]">
                  <span>{t("provider.columnName")}</span>
                  <span>{t("provider.companyContext")}</span>
                  <span>{t("provider.columnEffort")}</span>
                </div>
                {models.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-muted-foreground" role="status">
                    {t("provider.companyModelEmpty")}
                  </p>
                ) : (
                  models.map((model) => (
                    <div
                      key={model.api_id}
                      className="grid items-center gap-3 border-t border-border/50 px-3 py-2.5 first:border-t-0 @min-[34rem]/settings-card:grid-cols-[minmax(0,1fr)_7rem_5rem]"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm">{model.label}</p>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">{model.api_id}</p>
                      </div>
                      <span className="text-xs text-muted-foreground">
                        {typeof model.contextWindow === "number" && model.contextWindow > 0
                          ? t("provider.companyWindow", { tokens: Math.round(model.contextWindow / 1000) })
                          : "—"}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {t(`companyModel.levels.${reasoning.reasoningLevel}`)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
            <SettingRow title={t("provider.companyDisplayName")} aligned>
              <div className="flex w-full items-center gap-2">
                <Input
                  id="company-model-display-name"
                  className="min-w-0 flex-1"
                  value={pendingName}
                  placeholder={t("provider.companyName")}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") saveName()
                  }}
                />
                <Button className="rounded-sm" disabled={!nameDirty} onClick={saveName}>
                  {t("provider.companyDisplayNameSave")}
                </Button>
              </div>
            </SettingRow>
            <CompanyReasoningRow />
          </>
        )}
      </div>
    </SettingsCard>
  )
}
