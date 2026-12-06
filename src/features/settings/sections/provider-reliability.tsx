// The two reliability switches that belong to the provider page as a whole.
//
// Both are on by default, and both exist because the alternative is worse than a retry: a dropped
// connection used to cost the whole turn, and a model that went quiet for two minutes used to sit
// there until the reader gave up. Neither switch changes what the model is asked — one re-sends the
// same request, the other types 「继续」 into the turn that is already running.
//
// They are one compact block at the top of 设置 → 大模型 rather than two rows buried in a provider
// card: they apply to every provider, and a switch that only shows up under OpenRouter reads as an
// OpenRouter setting.

import { useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"

import { Switch } from "@/components/ui/switch"
import { FREE_MODEL_WATCH_SETTING } from "@/features/providers/free-model-watch"
import { autoNudgeEnabled, setAutoNudgeEnabled, subscribeAutoNudge } from "@/lib/auto-nudge"
import { gatewayRetryEnabled, setGatewayRetryEnabled, subscribeGatewayRetryEnabled } from "@/lib/gateway-retry-settings"
import {
  overload429ReminderDisabled,
  setOverload429ReminderDisabled,
  subscribeOverload429ReminderDisabled
} from "@/lib/overload-429-settings"
import {
  overloadNoticeEnabled,
  setOverloadNoticeEnabled,
  subscribeOverloadNoticeEnabled
} from "@/lib/overload-retry-settings"
import { useBooleanSetting } from "@/lib/use-boolean-setting"

/** One switch plus the sentence that explains it. Shared by both rows so they stay identical. */
type ReliabilityScope = "global" | "gpt" | "openrouter"

const SCOPE_STYLES: Record<ReliabilityScope, string> = {
  global: "border-foreground/20 bg-foreground/10 text-foreground/75",
  gpt: "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  openrouter: "border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300"
}

function ReliabilityRow({
  scope,
  title,
  desc,
  checked,
  onChange
}: {
  scope: ReliabilityScope
  title: string
  desc: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
          <span
            className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-medium ${SCOPE_STYLES[scope]}`}
          >
            {t(`provider.scope.${scope}`)}
          </span>
          <span aria-hidden="true" className="text-muted-foreground/50">
            ·
          </span>
          <span>{title}</span>
        </p>
        <p className="text-xs leading-5 text-muted-foreground">{desc}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={title} className="mt-0.5 shrink-0" />
    </div>
  )
}

export function ProviderReliabilitySettings() {
  const { t } = useTranslation()
  const retry = useSyncExternalStore(subscribeGatewayRetryEnabled, gatewayRetryEnabled, gatewayRetryEnabled)
  const nudge = useSyncExternalStore(subscribeAutoNudge, autoNudgeEnabled, autoNudgeEnabled)
  const overloadNotice = useSyncExternalStore(
    subscribeOverloadNoticeEnabled,
    overloadNoticeEnabled,
    overloadNoticeEnabled
  )
  const [freeWatch, setFreeWatch] = useBooleanSetting(FREE_MODEL_WATCH_SETTING)
  const reminder429Disabled = useSyncExternalStore(
    subscribeOverload429ReminderDisabled,
    overload429ReminderDisabled,
    overload429ReminderDisabled
  )

  return (
    <div className="space-y-4" data-provider-reliability="">
      <ReliabilityRow
        scope="gpt"
        title={t("defaultModel.overloadRetry")}
        desc={t("defaultModel.overloadRetryDesc")}
        checked={!overloadNotice}
        onChange={(enabled) => setOverloadNoticeEnabled(!enabled)}
      />
      <ReliabilityRow
        scope="openrouter"
        title={t("provider.freeWatchTitle")}
        desc={t("provider.freeWatchDesc")}
        checked={freeWatch}
        onChange={setFreeWatch}
      />
      <ReliabilityRow
        scope="openrouter"
        title={t("provider.overload429Reminder")}
        desc={t("provider.overload429ReminderDesc")}
        checked={reminder429Disabled}
        onChange={setOverload429ReminderDisabled}
      />
      <ReliabilityRow
        scope="global"
        title={t("settings.autoRetry")}
        desc={t("settings.autoRetryDesc")}
        checked={retry}
        onChange={setGatewayRetryEnabled}
      />
      <ReliabilityRow
        scope="global"
        title={t("settings.autoNudge")}
        desc={t("settings.autoNudgeDesc")}
        checked={nudge}
        onChange={setAutoNudgeEnabled}
      />
    </div>
  )
}
