import { ChevronRightIcon } from "lucide-react"
import { type ReactNode, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"

export function ModelAvailabilityGroups<T extends { enabled?: boolean | null }>({
  models,
  disabledOpen,
  onDisabledOpenChange,
  searching = false,
  enabledHeading = false,
  enabledHint,
  disabledByRelease = false,
  children
}: {
  models: readonly T[]
  disabledOpen?: boolean
  onDisabledOpenChange?: (open: boolean) => void
  searching?: boolean
  enabledHeading?: boolean
  enabledHint?: ReactNode
  disabledByRelease?: boolean
  children: (model: T, index: number) => ReactNode
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const enabled = models.filter((model) => model.enabled !== false)
  const disabled = models.filter((model) => model.enabled === false)

  return (
    <>
      {enabled.length > 0 && (enabledHeading || disabled.length > 0) && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-2.5 pt-1 text-xs text-muted-foreground">
          <h5 className="font-medium">{t("provider.enabledModels")}</h5>
          {enabledHint}
        </div>
      )}
      {enabled.map(children)}
      {disabled.length > 0 && (
        <Collapsible open={searching || (disabledOpen ?? expanded)} onOpenChange={onDisabledOpenChange ?? setExpanded}>
          <CollapsibleTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                disabled={searching}
                className="group w-full justify-start gap-2 rounded-lg border-border/60 bg-muted/25 px-2.5 text-xs text-muted-foreground disabled:opacity-100"
              />
            }
          >
            <ChevronRightIcon aria-hidden="true" className="size-3.5 rtl:-scale-x-100 group-aria-expanded:rotate-90" />
            <span>{t("provider.disabledModels")}</span>
            <span className="rounded-sm bg-muted px-1.5 tabular-nums">{disabled.length}</span>
            {disabledByRelease && <span className="ms-auto text-[11px]">{t("provider.openrouterReleaseOrder")}</span>}
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-2 pt-2">
            {disabled.map((model, index) => children(model, enabled.length + index))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  )
}
