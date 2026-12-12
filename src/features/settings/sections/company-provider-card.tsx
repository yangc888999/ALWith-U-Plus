import { Building2, ChevronDownIcon, GripVerticalIcon, RefreshCwIcon, SearchIcon, Trash2Icon, Zap } from "lucide-react"
import { useMemo, useState, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { commands } from "@/bindings"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/alwith-ui/select"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { useEnterpriseLogin } from "@/features/auth/use-enterprise-login"
import {
  companyModelReasoningSnapshot,
  type CompanyReasoningLevel,
  setCompanyModelReasoning,
  subscribeCompanyModelReasoning
} from "@/lib/company-model-config"
import { describeError } from "@/lib/error-text"
import { applyProvidersWhenIdle, type CustomProvider, loadProviders } from "@/lib/providers"
import { openSettingsWindow } from "@/lib/window-manager"

import { ComponentStatusPill } from "./component-card-parts"
import { ModelAvailabilityGroups } from "./model-availability-groups"
import { MODEL_TABLE_CONTAINER, MODEL_TABLE_GRID } from "./model-table-layout"
import { SettingRow, SettingsDetails } from "./shared"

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
 * Layout follows the provider cards: a titled card, a collapsible account section and a compact
 * model table. The company account owns every model field; only the default thinking level is a
 * local preference.
 */
export function CompanyProviderCard({ provider }: { provider: CustomProvider | null }) {
  const { t } = useTranslation()
  const login = useEnterpriseLogin()
  const [refreshing, setRefreshing] = useState(false)
  const reasoning = useSyncExternalStore(
    subscribeCompanyModelReasoning,
    companyModelReasoningSnapshot,
    companyModelReasoningSnapshot
  )
  const name = provider?.name?.trim() || t("provider.companyName")
  const models = provider?.models ?? []
  const [modelFilter, setModelFilter] = useState("")
  const filteredModels = useMemo(() => {
    const query = modelFilter.trim().toLowerCase()
    if (query === "") return models
    return models.filter(
      (model) => model.label.toLowerCase().includes(query) || model.api_id.toLowerCase().includes(query)
    )
  }, [models, modelFilter])

  // The native layer owns the gateway session and is the only judge (see `enterpriseSignedIn`).
  // The account service used to be consulted as a second opinion, and its stale record — it does
  // not learn about a gateway login — is what kept saying 未登录 while the models worked.
  const signedIn = login.authorized
  const needsLogin = !login.checking && !signedIn
  const expired = login.renewal !== null && (login.renewal.requires_login || login.renewal.error !== null)
  const changeReasoning = (level: CompanyReasoningLevel): void => {
    setCompanyModelReasoning(level)
    void commands
      .setCompanyModelReasoning({ level })
      .catch((failure: unknown) => console.error("[company-model] push failed", failure))
  }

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
    <div
      className="@container/provider space-y-5 rounded-xl border p-5"
      data-testid="company-provider-card"
      data-surface="provider"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Building2 className="size-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{name}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("provider.companyModelsHint", { count: models.length })}
          </p>
        </div>
        <ComponentStatusPill ok={signedIn} busy={login.checking} label={shortState} />
      </div>
      <div className="space-y-4">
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
            {login.error
              ? t("provider.companyUnknownHint")
              : expired
                ? t("provider.companyExpiredHint")
                : t("provider.companyHint")}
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
                  {refreshing ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon className="size-4" />}
                  {t("provider.syncModels")}
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2 py-1">
                <div className="relative min-w-[12rem] flex-1">
                  <SearchIcon
                    className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    value={modelFilter}
                    onChange={(event) => setModelFilter(event.target.value)}
                    placeholder={t("provider.filterPlaceholder")}
                    aria-label={t("provider.filterPlaceholder")}
                    spellCheck={false}
                    className="h-8 ps-8 text-xs"
                  />
                </div>
                <span className="shrink-0 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
                  {t("provider.showCount", { shown: filteredModels.length, total: models.length })}
                </span>
              </div>
              <div className={`${MODEL_TABLE_CONTAINER} rounded-xl border border-border/60`}>
                <div className="px-2">
                  <div
                    className={`${MODEL_TABLE_GRID} border-b border-border/50 bg-muted/20 px-2.5 py-2 text-[11px] font-medium text-muted-foreground`}
                  >
                    <span aria-hidden="true" />
                    <span className="whitespace-nowrap">{t("provider.columnName")}</span>
                    <span className="whitespace-nowrap">{t("provider.columnEffort")}</span>
                    <span className="text-center whitespace-nowrap">{t("provider.columnFast")}</span>
                    <span className="text-center whitespace-nowrap">{t("provider.columnEnabled")}</span>
                    <span className="text-center whitespace-nowrap">{t("provider.columnDelete")}</span>
                  </div>
                  {models.length === 0 ? (
                    <p className="px-3 py-4 text-center text-xs text-muted-foreground" role="status">
                      {t("provider.companyModelEmpty")}
                    </p>
                  ) : filteredModels.length === 0 ? (
                    <p className="px-3 py-4 text-center text-xs text-muted-foreground" role="status">
                      {t("provider.noMatches")}
                    </p>
                  ) : (
                    <div className="space-y-2 py-2">
                      <ModelAvailabilityGroups models={filteredModels} searching={modelFilter.trim() !== ""}>
                      {(model) => (
                        <Collapsible key={model.api_id} className="group rounded-lg border">
                          <div className={`${MODEL_TABLE_GRID} px-2.5 py-2`}>
                            <span
                              role="button"
                              tabIndex={-1}
                              aria-label={t("provider.companyModelManaged")}
                              aria-disabled="true"
                              title={t("provider.companyModelManaged")}
                              className="justify-self-center text-muted-foreground opacity-30"
                            >
                              <GripVerticalIcon className="size-3.5" aria-hidden="true" />
                            </span>
                            <CollapsibleTrigger
                              render={
                                <button
                                  type="button"
                                  className="flex w-full min-w-0 items-center gap-1.5 p-0 py-0.5 text-start"
                                />
                              }
                            >
                              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-180" />
                              <span className="min-w-0 truncate text-sm leading-4" title={model.label}>{model.label}</span>
                              <span className="sr-only">{model.api_id}</span>
                            </CollapsibleTrigger>
                            <div className="min-w-0">
                              <Select
                                value={reasoning.reasoningLevel}
                                onValueChange={(value) => changeReasoning((value ?? "max") as CompanyReasoningLevel)}
                              >
                                <SelectTrigger
                                  className="h-8 w-full min-w-0 text-xs"
                                  aria-label={t("companyModel.reasoningLabel")}
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="low">low</SelectItem>
                                  <SelectItem value="high">high</SelectItem>
                                  <SelectItem value="max">max</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            <Zap
                              className="size-4 justify-self-center text-muted-foreground/45"
                              aria-label={t("provider.modelFastMode")}
                              aria-disabled="true"
                            />
                            <div className="justify-self-center">
                              <Switch
                                checked={model.enabled !== false}
                                disabled
                                aria-label={t("provider.modelEnabled")}
                                title={t("provider.companyModelManaged")}
                                className="opacity-55"
                              />
                            </div>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="justify-self-center text-muted-foreground/45"
                              aria-label={t("provider.companyModelManaged")}
                              title={t("provider.companyModelManaged")}
                              disabled
                            >
                              <Trash2Icon className="size-4" />
                            </Button>
                          </div>
                          <CollapsibleContent className="space-y-3 border-t px-3 py-3">
                            <label className="grid gap-1 text-xs">
                              <span className="text-muted-foreground">{t("provider.modelId")}</span>
                              <Input
                                value={model.api_id}
                                readOnly
                                aria-readonly="true"
                                className="font-mono text-xs opacity-60"
                              />
                            </label>
                          </CollapsibleContent>
                        </Collapsible>
                      )}
                      </ModelAvailabilityGroups>
                    </div>
                  )}
                </div>
              </div>
            </section>
            <p className="text-xs leading-5 text-muted-foreground">{t("companyModel.note")}</p>
          </>
        )}
      </div>
    </div>
  )
}
