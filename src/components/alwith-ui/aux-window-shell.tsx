// Shell of auxiliary windows, reduced from ALwith Desktop's aux-window-shell: the sidebar
// form (the sidebar fills the window height, the traffic lights float over it, a hairline
// separates it from the content; header and footer belong to the right column).
import { PanelLeftIcon, XIcon } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"

const IS_WINDOWS = navigator.platform.includes("Win")

export function AuxWindowShell({
  title,
  showTitleBar = true,
  sidebar,
  sidebarClassName,
  className,
  children
}: {
  title?: ReactNode
  showTitleBar?: boolean
  sidebar: ReactNode
  sidebarClassName?: string
  className?: string
  children: ReactNode
}) {
  const compact = useIsMobile()
  const [navigationOpen, setNavigationOpen] = useState(false)
  const { t, i18n } = useTranslation()
  useEffect(() => {
    if (!compact) setNavigationOpen(false)
  }, [compact])
  return (
    <div className={cn("flex h-screen min-w-0 overflow-hidden bg-background", className)}>
      {!compact && (
        <aside className={cn("flex shrink-0 flex-col border-e border-border bg-sidebar", sidebarClassName)}>
          {/* Windows uses a native title bar outside the webview. */}
          {!IS_WINDOWS && <div className="h-8 shrink-0" data-tauri-drag-region="deep" />}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{sidebar}</div>
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {(showTitleBar || compact) && (
          <div
            className={cn(
              "relative flex h-8 shrink-0 items-center gap-1 pe-2",
              compact && !IS_WINDOWS ? "ps-20" : "ps-2"
            )}
            data-tauri-drag-region="deep"
          >
            {compact && (
              <Sheet open={navigationOpen} onOpenChange={setNavigationOpen}>
                <SheetTrigger
                  render={<Button variant="ghost" size="icon-sm" aria-label={t("actions.openNavigation")} />}
                >
                  <PanelLeftIcon className="size-4" />
                </SheetTrigger>
                <SheetContent
                  side={i18n.dir() === "rtl" ? "right" : "left"}
                  showCloseButton={false}
                  aria-describedby={undefined}
                  className="w-[min(20rem,85vw)]! gap-0 bg-sidebar p-0"
                >
                  <SheetHeader className="flex-row items-center justify-between">
                    <SheetTitle>{t("actions.navigation")}</SheetTitle>
                    <SheetClose render={<Button variant="ghost" size="icon-sm" aria-label={t("actions.close")} />}>
                      <XIcon className="size-4" />
                    </SheetClose>
                  </SheetHeader>
                  <div
                    className="flex min-h-0 flex-1 flex-col overflow-y-auto"
                    onClick={(event) => {
                      if (event.target instanceof Element && event.target.closest("button, a")) setNavigationOpen(false)
                    }}
                  >
                    {sidebar}
                  </div>
                </SheetContent>
              </Sheet>
            )}
            {title && (
              <span className="absolute start-1/2 max-w-[65%] -translate-x-1/2 truncate text-[13px] font-semibold text-muted-foreground rtl:translate-x-1/2">
                {title}
              </span>
            )}
            <div className="h-full flex-1" data-tauri-drag-region="deep" />
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </div>
    </div>
  )
}
