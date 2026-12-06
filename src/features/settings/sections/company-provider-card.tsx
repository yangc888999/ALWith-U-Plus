import { Building2, RefreshCwIcon, Trash2Icon, Zap } from "lucide-react"
import { useState, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/alwith-ui/select"
import { commands } from "@/bindings"
import { useEnterpriseLogin } from "@/features/auth/use-enterprise-login"
import {
  companyModelReasoningSnapshot,
  setCompanyModelReasoning,
  subscribeCompanyModelReasoning,
  type CompanyReasoningLevel
} from "@/lib/company-model-config"
import { describeError } from "@/lib/error-text"
import { applyProvidersWhenIdle, loadProviders, type CustomProvider } from "@/lib/providers"
import { openSettingsWindow } from "@/lib/window-manager"

import { ComponentStatusPill } from "./component-card-parts"
import { SettingRow, SettingsDetails } from "./shared"

/** The tab id the company provider uses while no account has issued one yet. */
export const COMPANY_PROVIDER_TAB = "__company__"

const COMPANY_MODEL_TABLE_GRID =
  "grid grid-cols-[minmax(14rem,1fr)_7rem_3rem_3.25rem_2.5rem] items-center gap-x-3"
const COMPANY_MODEL_TABLE_MIN_WIDTH = "min-w-[34rem]"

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
    <div className="@container/provider space-y-5 rounded-xl border p-5" data-testid="company-provider-card" data-surface="provider">
      <div className="flex flex-wrap items-center gap-3">
        <Building2 className="size-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{name}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("provider.companyModelsHint", { count: models.length })}</p>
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
              <div className="overflow-x-auto rounded-xl border border-border/60">
                <div className={COMPANY_MODEL_TABLE_MIN_WIDTH}>
                  <div
                    className={`${COMPANY_MODEL_TABLE_GRID} border-b border-border/50 bg-muted/20 px-3 py-2 text-[11px] font-medium text-muted-foreground`}
                  >
                    <span>{t("provider.columnName")}</span>
                    <span>{t("provider.columnEffort")}</span>
                    <span className="text-center">{t("provider.columnFast")}</span>
                    <span className="text-center">{t("provider.columnEnabled")}</span>
                    <span className="text-center">{t("provider.columnDelete")}</span>
                  </div>
                  {models.length === 0 ? (
                    <p className="px-3 py-4 text-center text-xs text-muted-foreground" role="status">
                      {t("provider.companyModelEmpty")}
                    </p>
                  ) : (
                    models.map((model) => (
                      <div
                        key={model.api_id}
                        className={`${COMPANY_MODEL_TABLE_GRID} border-t border-border/50 px-3 py-2.5 first:border-t-0`}
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm">{model.label}</p>
                          <span className="sr-only">{model.api_id}</span>
                        </div>
                        <Select
                          value={reasoning.reasoningLevel}
                          onValueChange={(value) => changeReasoning((value ?? "max") as CompanyReasoningLevel)}
                        >
                          <SelectTrigger className="h-8 w-full min-w-0 text-xs" aria-label={t("companyModel.reasoningLabel")}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="low">{t("companyModel.levels.low")}</SelectItem>
                            <SelectItem value="high">{t("companyModel.levels.high")}</SelectItem>
                            <SelectItem value="max">{t("companyModel.levels.max")}</SelectItem>
                          </SelectContent>
                        </Select>
                        <Zap
                          className="size-4 justify-self-center text-muted-foreground/45"
                          aria-label={t("provider.modelFastMode")}
                          aria-disabled="true"
                        />
                        <Switch
                          checked
                          disabled
                          aria-label={t("provider.modelEnabled")}
                          title={t("provider.companyModelManaged")}
                          className="justify-self-center opacity-55"
                        />
                        <Trash2Icon
                          className="size-4 justify-self-center text-muted-foreground/45"
                          aria-label={t("provider.removeModel")}
                          aria-disabled="true"
                        />
                      </div>
                    ))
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
