import { OverflowMarquee } from "@alwith/module-chat/session-list"
import { type ReactNode, useContext } from "react"
import { createPortal } from "react-dom"

import { WorkspaceChatTrailingContext } from "@/features/workspace/context"
import { cn } from "@/lib/utils"

/** The floating surface supplies its top bar; the main surface keeps its own header. */
export function ChatHeader({
  target,
  title,
  children
}: {
  target?: HTMLElement | null
  title: string
  children: ReactNode
}) {
  const floating = target !== undefined
  // The workspace's HTML-preview controls belong to the conversation column's right edge, not to
  // the file column. The provider is only mounted around the main workspace, so floating chats
  // keep their own compact header.
  const chatTrailing = useContext(WorkspaceChatTrailingContext)
  const content = (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-1.5" data-tauri-drag-region="deep">
        <OverflowMarquee
          className={cn(
            "block min-w-0 text-sm font-semibold select-none [&>span]:pointer-events-none",
            floating ? "max-w-[50vw]" : "flex-1"
          )}
          data-tauri-drag-region
        >
          {title}
        </OverflowMarquee>
      </div>
      {children}
      {chatTrailing}
    </>
  )
  if (floating) return target === null ? null : createPortal(content, target)
  return (
    <header
      className="@container relative flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 px-3"
      data-main-chat-header
      data-tauri-drag-region="deep"
    >
      {content}
    </header>
  )
}
