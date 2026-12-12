import { type ReactNode, useId, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"

import { Switch } from "@/components/ui/switch"
import { FREE_MODEL_WATCH_SETTING } from "@/features/providers/free-model-watch"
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

type ReliabilityScope = "global" | "gpt" | "openrouter"

function ReliabilityGroup({ scope, children }: { scope: ReliabilityScope; children: ReactNode }) {
  const { t } = useTranslation()
  const heading = useId()
  return (
    <section aria-labelledby={heading} className="space-y-2 py-3 first:pt-0">
      <h3 id={heading} className="text-xs font-semibold text-muted-foreground">
        {t(`provider.scope.${scope}`)}
      </h3>
      <ul role="list" className="list-disc space-y-3 ps-4 marker:text-muted-foreground">{children}</ul>
    </section>
  )
}

function ReliabilityRow({
  title,
  desc,
  checked,
  onChange
}: {
  title: string
  desc: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  const label = useId()
  const detail = useId()
  return (
    <li>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div className="min-w-0">
          <p id={label} className="text-sm font-medium">{title}</p>
          <p id={detail} className="mt-0.5 text-xs leading-5 text-muted-foreground">{desc}</p>
        </div>
        <Switch
          checked={checked}
          onCheckedChange={onChange}
          aria-labelledby={label}
          aria-describedby={detail}
          className="mt-0.5"
        />
      </div>
    </li>
  )
}

export function ProviderReliabilitySettings() {
  const { t } = useTranslation()
  const retry = useSyncExternalStore(subscribeGatewayRetryEnabled, gatewayRetryEnabled, gatewayRetryEnabled)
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
    <div className="divide-y divide-border/70" data-provider-reliability="">
      <ReliabilityGroup scope="global">
        <ReliabilityRow
          title={t("provider.gatewayRetry")}
          desc={t("provider.gatewayRetryDesc")}
          checked={retry}
          onChange={setGatewayRetryEnabled}
        />
      </ReliabilityGroup>
      <ReliabilityGroup scope="gpt">
        <ReliabilityRow
          title={t("defaultModel.overloadRetry")}
          desc={t("defaultModel.overloadRetryDesc")}
          checked={!overloadNotice}
          onChange={(enabled) => setOverloadNoticeEnabled(!enabled)}
        />
      </ReliabilityGroup>
      <ReliabilityGroup scope="openrouter">
        <ReliabilityRow
          title={t("provider.overload429Reminder")}
          desc={t("provider.overload429ReminderDesc")}
          checked={reminder429Disabled}
          onChange={setOverload429ReminderDisabled}
        />
        <ReliabilityRow
          title={t("provider.freeWatchTitle")}
          desc={t("provider.freeWatchDesc")}
          checked={freeWatch}
          onChange={setFreeWatch}
        />
      </ReliabilityGroup>
    </div>
  )
}
