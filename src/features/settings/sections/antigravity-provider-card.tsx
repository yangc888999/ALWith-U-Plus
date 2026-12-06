import { CheckIcon, SaveIcon, Trash2Icon, Zap } from "lucide-react"
import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"

import { AntigravityLogo } from "@/components/icons/antigravity-logo"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/alwith-ui/select"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { modelFastModeSnapshot, setModelFastMode, subscribeModelFastMode } from "@/lib/model-fast-mode"
import { gatewayModelId, type CustomModel, type CustomProvider } from "@/lib/providers"

const ANTIGRAVITY_MODEL_TABLE_GRID =
  "grid grid-cols-[minmax(14rem,1fr)_7rem_3rem_3.25rem_2.5rem] items-center gap-x-3"
const ANTIGRAVITY_MODEL_TABLE_MIN_WIDTH = "min-w-[34rem]"

function effortOptions(model: CustomModel): string[] {
  const levels = model.reasoningLevels ?? []
  const current = model.defaultReasoningLevel?.trim() ?? ""
  return current === "" || levels.includes(current) ? levels : [...levels, current]
}

/**
 * The Google account continues to own authentication, model ids and capabilities. Readers may
 * still choose the presentation label and whether an account-published model enters ALWith's
 * shared picker, exactly like the other provider model tables.
 */
export function AntigravityProviderCard({
  provider,
  revision,
  busy,
  onSaveModels
}: {
  provider: CustomProvider
  revision: number
  busy: boolean
  onSaveModels: (revision: number, models: CustomModel[]) => Promise<CustomModel[] | null>
}) {
  const { t } = useTranslation()
  const fastModes = useSyncExternalStore(subscribeModelFastMode, modelFastModeSnapshot, modelFastModeSnapshot)
  const [models, setModels] = useState<CustomModel[]>(provider.models)
  const [savedModels, setSavedModels] = useState<CustomModel[]>(provider.models)

  useEffect(() => {
    setModels(provider.models)
    setSavedModels(provider.models)
  }, [provider.models, revision])

  const dirty = useMemo(
    () =>
      models.some((model, index) => {
        const saved = savedModels[index]
        return saved?.api_id !== model.api_id || saved.label !== model.label || saved.enabled !== model.enabled
      }),
    [models, savedModels]
  )

  const updateModel = (apiId: string, patch: Partial<CustomModel>): void => {
    setModels((current) => current.map((model) => (model.api_id === apiId ? { ...model, ...patch } : model)))
  }

  const save = async (): Promise<void> => {
    const next = models.map((model) => ({ ...model, label: model.label.trim() || model.api_id }))
    const saved = await onSaveModels(revision, next)
    if (saved !== null) {
      setModels(saved)
      setSavedModels(saved)
    }
  }

  return (
    <div className="@container/provider space-y-5 rounded-xl border p-5" data-testid="antigravity-provider-card" data-surface="provider">
      <div className="flex min-w-0 items-center gap-3">
        <AntigravityLogo className="size-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{provider.name}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("provider.antigravityModelsHint", { count: models.length })}</p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
          <CheckIcon className="size-3" />
          {t("provider.antigravityConnected")}
        </span>
      </div>

      <div className="space-y-3 border-t pt-4">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="min-w-0">
            <h4 className="text-sm font-medium">{t("provider.models")}</h4>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{t("provider.antigravityModelsDescription")}</p>
          </div>
          {dirty && (
            <Button size="sm" className="shrink-0" disabled={busy} onClick={() => void save()}>
              {busy ? <Spinner data-icon="inline-start" /> : <SaveIcon className="size-4" />}
              {t("provider.saveModels")}
            </Button>
          )}
        </div>

        <div className="overflow-x-auto rounded-xl border border-border/60" data-testid="antigravity-model-table">
          <div className={ANTIGRAVITY_MODEL_TABLE_MIN_WIDTH}>
            <div className={`${ANTIGRAVITY_MODEL_TABLE_GRID} border-b border-border/50 bg-muted/20 px-3 py-2 text-[11px] font-medium text-muted-foreground`}>
              <span>{t("provider.columnName")}</span>
              <span>{t("provider.columnEffort")}</span>
              <span className="text-center">{t("provider.columnFast")}</span>
              <span className="text-center">{t("provider.columnEnabled")}</span>
              <span className="text-center">{t("provider.columnDelete")}</span>
            </div>
            {models.map((model) => (
              <div
                key={model.api_id}
                className={`${ANTIGRAVITY_MODEL_TABLE_GRID} border-t border-border/50 px-3 py-2.5 first:border-t-0`}
              >
                <div className="min-w-0 space-y-1">
                  <Input
                    value={model.label}
                    aria-label={`${t("provider.modelName")} ${model.api_id}`}
                    className="h-8 min-w-0 text-sm"
                    onChange={(event) => updateModel(model.api_id, { label: event.target.value })}
                  />
                </div>
                <Select
                  value={model.defaultReasoningLevel?.trim() || "auto"}
                  onValueChange={(value) =>
                    updateModel(model.api_id, {
                      defaultReasoningLevel: value === "auto" || value === null ? "" : value,
                      defaultReasoningLevelExplicit: value !== "auto" && value !== null
                    })
                  }
                >
                  <SelectTrigger className="h-8 w-full min-w-0 text-xs" aria-label={t("provider.modelDefaultEffort")}>
                    <SelectValue placeholder={t("provider.modelDefaultEffortAuto")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t("provider.modelDefaultEffortAuto")}</SelectItem>
                    {effortOptions(model).map((level) => (
                      <SelectItem key={level} value={level}>
                        {level}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className={
                    fastModes[gatewayModelId(provider.id, model.api_id)] === true
                      ? "justify-self-center text-emerald-500"
                      : "justify-self-center text-muted-foreground"
                  }
                  aria-label={t("provider.modelFastMode")}
                  aria-pressed={fastModes[gatewayModelId(provider.id, model.api_id)] === true}
                  title={t("provider.modelFastModeHint")}
                  onClick={() => {
                    const runtimeModelId = gatewayModelId(provider.id, model.api_id)
                    setModelFastMode(runtimeModelId, fastModes[runtimeModelId] !== true)
                  }}
                >
                  <Zap
                    className="size-4"
                    fill={fastModes[gatewayModelId(provider.id, model.api_id)] === true ? "currentColor" : "none"}
                    aria-hidden="true"
                  />
                </Button>
                <Switch
                  aria-label={`${t("provider.modelEnabled")} ${model.api_id}`}
                  checked={model.enabled !== false}
                  onCheckedChange={(enabled) => updateModel(model.api_id, { enabled })}
                  className="justify-self-center"
                />
                <Trash2Icon className="size-4 justify-self-center text-muted-foreground/45" aria-disabled="true" />
              </div>
            ))}
          </div>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">{t("provider.antigravityOverrideHint")}</p>
      </div>
    </div>
  )
}
