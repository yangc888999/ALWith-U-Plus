import {
  OverflowMarquee,
  relativeTime,
  ROW_HIGHLIGHT,
  TRAILING_GROUP,
  TrailingSwap,
  useProjectSessions,
  useSidebarOverlay
} from "@alwith/module-chat/session-list"
import { FolderClosedIcon, MessageSquareIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { type ReactElement, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import type { SessionSummary } from "@/agent/client"
import { commands } from "@/bindings"
import { Pane } from "@/components/alwith-ui/pane"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Separator } from "@/components/ui/separator"
import { CollectionPicker } from "@/features/collection/collection-menu"
import { pendingChatGroup, type PendingChatRow } from "@/features/sessions/pending-chat"
import { PendingChatButton } from "@/features/sessions/pending-chat-button"
import { ProjectPathAction } from "@/features/sessions/project-path-action"
import { SessionListHostProvider } from "@/features/sessions/session-list-host"
import { useChatWindowSurface, useMainWindowSurface } from "@/lib/chat-window-state"
import { client, useApp } from "@/lib/client"
import { describeError } from "@/lib/error-text"
import { basename } from "@/lib/path"
import { cn } from "@/lib/utils"

import { newChatDirectory } from "./new-chat-directory"

type ProjectActions = {
  actionLabel?: string
  cwd: string | null
  currentSessionId?: string | null
  pendingChat?: PendingChatRow | null
  onSelectPending?: () => void
  onSelect: (sessionRow: SessionSummary) => void
  onNewChat: (cwd: string | null) => void
  /** The sidebar project menu is an actions menu; recent conversations already live in the list. */
  showSessions?: boolean
  /**
   * Leave the project before its conversations are deleted. This must not create another chat in
   * the same directory: a fresh project draft would immediately recreate the group that was just
   * removed, which made "删除项目" look like a no-op in the sidebar.
   */
  onExitProject?: () => void
}

type DirectoryState =
  { status: "loading" } | { status: "ready"; cwd: string } | { status: "failed"; error: string; retry: () => void }

/** Quick chats share the sidebar group; the host's default workspace is only the folder action. */
export function ChatProjectMenu({ cwd, ...actions }: ProjectActions & { trigger?: ReactElement }) {
  const project = newChatDirectory(cwd)
  const [directory, setDirectory] = useState<DirectoryState>({ status: "loading" })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (project !== null) return
    // A retry belongs to this directory request, not a subsequently selected project.
    void attempt
    let active = true
    setDirectory({ status: "loading" })
    void commands.draftDirectory({ cwd: null }).then(
      (cwd) => {
        if (active) setDirectory({ status: "ready", cwd })
      },
      (error) => {
        if (active)
          setDirectory({
            status: "failed",
            error: describeError(error),
            retry: () => setAttempt((value) => value + 1)
          })
      }
    )
    return () => {
      active = false
    }
  }, [project, attempt])
  return (
    <ProjectPopover
      {...actions}
      cwd={project}
      directory={project === null ? directory : { status: "ready", cwd: project }}
    />
  )
}

/** Sidebar hover and header click resolve the same group and folder. */
export function ProjectSessionPopover(props: ProjectActions & { trigger?: ReactElement }) {
  return <ChatProjectMenu {...props} />
}

/** Header click and sidebar hover share the same list and actions, as in Desktop. */
function ProjectPopover({
  actionLabel,
  cwd,
  currentSessionId,
  directory,
  pendingChat,
  onSelectPending,
  onSelect,
  onNewChat,
  showSessions = true,
  onExitProject,
  trigger
}: ProjectActions & {
  directory: DirectoryState
  trigger?: ReactElement
}) {
  const { t } = useTranslation()
  const label = cwd === null ? t("sidebar.quickChats") : basename(cwd)
  const [open, setOpen] = useState(false)
  useSidebarOverlay(open)
  const skipFocus = useRef(false)
  const popupRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [collectionOpen, setCollectionOpen] = useState(false)
  const expandPointer = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (trigger === undefined || !open || !expanded || collectionOpen) return
    const popup = popupRef.current
    const projectTrigger = triggerRef.current
    if (popup === null || projectTrigger === null) throw new Error("Project popup is not mounted")
    let reachedPopup = false
    const onMouseMove = (event: MouseEvent) => {
      const { clientX: x, clientY: y } = event
      const previous = expandPointer.current
      if (previous !== null && previous.x === x && previous.y === y) return
      expandPointer.current = { x, y }
      const target = event.target
      if (target instanceof Node && (popup.contains(target) || projectTrigger.contains(target))) {
        reachedPopup = true
        return
      }
      const popupBounds = popup.getBoundingClientRect()
      if (
        !reachedPopup &&
        previous !== null &&
        distanceToPopup({ x, y }, popupBounds) <= distanceToPopup(previous, popupBounds)
      )
        return
      const triggerBounds = projectTrigger.getBoundingClientRect()
      const inHorizontalGap =
        y >= Math.max(popupBounds.top, triggerBounds.top) &&
        y <= Math.min(popupBounds.bottom, triggerBounds.bottom) &&
        ((x >= triggerBounds.right && x <= popupBounds.left) || (x >= popupBounds.right && x <= triggerBounds.left))
      const inVerticalGap =
        x >= Math.max(popupBounds.left, triggerBounds.left) &&
        x <= Math.min(popupBounds.right, triggerBounds.right) &&
        ((y >= triggerBounds.bottom && y <= popupBounds.top) || (y >= popupBounds.bottom && y <= triggerBounds.top))
      if (!inHorizontalGap && !inVerticalGap) setOpen(false)
    }
    document.addEventListener("mousemove", onMouseMove)
    return () => document.removeEventListener("mousemove", onMouseMove)
  }, [trigger, open, expanded, collectionOpen])
  const leave = (action: () => void) => {
    skipFocus.current = true
    setOpen(false)
    action()
  }
  return (
    <Popover
      open={open}
      onOpenChange={(value, details) => {
        if (trigger !== undefined && details.reason === "trigger-press") {
          details.cancel()
          return
        }
        if (!value && (expandPointer.current !== null || collectionOpen) && details.reason === "trigger-hover") {
          details.cancel()
          return
        }
        if (value && !open) {
          skipFocus.current = false
          expandPointer.current = null
          setExpanded(false)
          setCollectionOpen(false)
        }
        setOpen(value)
      }}
    >
      {trigger === undefined ? (
        <PopoverTrigger
          ref={triggerRef}
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0 transition-colors duration-150 ease-out hover:bg-foreground/8 aria-expanded:bg-foreground/8 dark:hover:bg-foreground/8"
              aria-label={actionLabel ?? label}
              title={actionLabel ?? cwd ?? label}
            />
          }
        >
          {actionLabel ? <MessageSquareIcon /> : <FolderClosedIcon />}
        </PopoverTrigger>
      ) : (
        <PopoverTrigger
          ref={triggerRef}
          openOnHover
          nativeButton={false}
          role="presentation"
          tabIndex={-1}
          render={trigger}
        />
      )}
      <PopoverContent
        ref={popupRef}
        data-sidebar-popover={trigger === undefined ? undefined : ""}
        side={trigger === undefined ? "bottom" : "inline-end"}
        align="start"
        aria-label={label}
        initialFocus={trigger === undefined ? popupRef : false}
        finalFocus={() => !skipFocus.current}
        className="max-h-[var(--available-height)] w-80 max-w-[calc(100vw-1rem)] gap-0 overflow-hidden px-0 py-1"
      >
        {open && (
          // The popover also opens from chat headers, outside the sidebar's session list.
          <SessionListHostProvider>
            <ProjectContents
              key={cwd ?? "quick-chats"}
              cwd={cwd}
              currentSessionId={currentSessionId}
              pendingChat={pendingChat}
              onSelectPending={() => leave(() => onSelectPending?.())}
              directory={directory}
              expanded={expanded}
              onExpand={(x, y) => {
                expandPointer.current = { x, y }
                setExpanded(true)
              }}
              onSelect={(sessionRow) => leave(() => {
                if (sessionRow.sessionId !== currentSessionId) onSelect(sessionRow)
              })}
              onNewChat={() => leave(() => onNewChat(cwd))}
              showSessions={showSessions}
              onExitProject={() => leave(() => onExitProject?.())}
              onOpened={() => setOpen(false)}
              onCollectionOpenChange={setCollectionOpen}
            />
          </SessionListHostProvider>
        )}
      </PopoverContent>
    </Popover>
  )
}

function distanceToPopup(point: { x: number; y: number }, bounds: DOMRect): number {
  const horizontal = point.x < bounds.left ? bounds.left - point.x : point.x > bounds.right ? point.x - bounds.right : 0
  const vertical = point.y < bounds.top ? bounds.top - point.y : point.y > bounds.bottom ? point.y - bounds.bottom : 0
  return Math.hypot(horizontal, vertical)
}

function ProjectContents({
  cwd,
  currentSessionId,
  pendingChat,
  onSelectPending,
  directory,
  onSelect,
  onNewChat,
  showSessions,
  onExitProject,
  onOpened,
  expanded,
  onExpand,
  onCollectionOpenChange
}: Omit<ProjectActions, "onNewChat"> & {
  onNewChat: () => void
  directory: DirectoryState
  onOpened: () => void
  expanded: boolean
  onExpand: (x: number, y: number) => void
  onCollectionOpenChange: (open: boolean) => void
}) {
  const { t, i18n } = useTranslation()
  const { result, retry } = useProjectSessions(cwd)
  const mainSessionId = useMainWindowSurface((state) => (state.visible ? state.sessionId : null))
  const chatSessionId = useChatWindowSurface((state) => (state.visible ? state.sessionId : null))
  const activeDraftId = useApp((state) => {
    const id = currentSessionId ?? mainSessionId
    return id !== null && state.draftSessions[id] === "main" ? id : null
  })
  const localRow =
    pendingChat && pendingChatGroup(pendingChat.directory) === pendingChatGroup(cwd) &&
    !(result?.status === "ready" && result.sessionRows.some((row) => row.sessionId === pendingChat.sessionId))
      ? pendingChat
      : null
  const sessionRows =
    result?.status === "ready"
      ? result.sessionRows.filter(
          (sessionRow) =>
            sessionRow.sessionId === activeDraftId ||
            (sessionRow.sessionId !== currentSessionId &&
              sessionRow.sessionId !== mainSessionId &&
              sessionRow.sessionId !== chatSessionId)
        )
      : []
  const listRef = useRef<HTMLDivElement>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const deleteProject = async (): Promise<void> => {
    if (cwd === null || deleting) return
    const rows = result?.status === "ready" ? result.sessionRows : []
    setDeleting(true)
    try {
      // Leave the project first when the host has a neutral surface. Never fall back to
      // `onNewChat`: that callback creates a draft in this same directory and would keep the
      // project group alive after every recorded session is gone (the reported no-op).
      onExitProject?.()
      for (const row of rows) await client.delete(row.sessionId)
    } catch (error) {
      toast.error(describeError(error))
    } finally {
      setDeleting(false)
      setConfirmingDelete(false)
    }
  }
  return (
    <>
      {showSessions && (
        <>
          <Pane
            className="flex max-h-70 flex-auto flex-col pe-0"
            viewportClassName="h-auto min-h-0 pe-0"
            viewportRef={listRef}
            viewportProps={{ tabIndex: -1 }}
          >
            {localRow && <PendingChatButton row={localRow} onSelect={onSelectPending} />}
            {(result === undefined || result.status === "loading") && (
              <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
                {t("chat.project.loading")}
              </p>
            )}
            {result?.status === "failed" && (
              <div className="px-3 py-2">
                <p role="alert" className="text-sm text-muted-foreground">
                  {result.error}
                </p>
                <Button variant="ghost" size="sm" onClick={retry}>
                  {t("actions.retry")}
                </Button>
              </div>
            )}
            {result?.status === "ready" && localRow === null && sessionRows.length === 0 && (
              <p className="px-3 py-2 text-sm text-muted-foreground">{t("sidebar.noResults")}</p>
            )}
            {result?.status === "ready" &&
              (expanded ? sessionRows : sessionRows.slice(0, 5)).map((sessionRow) => (
                <div
                  key={sessionRow.sessionId}
                  className={cn(
                    TRAILING_GROUP,
                    ROW_HIGHLIGHT,
                    "flex h-8 w-full items-center gap-2 rounded-none px-3 focus-within:bg-foreground/8"
                  )}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 min-w-0 flex-1 justify-start gap-2 rounded-sm border-0 p-0 font-normal hover:bg-transparent dark:hover:bg-transparent"
                    data-hover-background="none"
                    aria-label={sessionRow.title ?? t("sidebar.untitled")}
                    onClick={() => onSelect(sessionRow)}
                  >
                    <MessageSquareIcon />
                    <OverflowMarquee className="flex-1 text-start">
                      {sessionRow.title ?? t("sidebar.untitled")}
                    </OverflowMarquee>
                  </Button>
                  <TrailingSwap
                    content={
                      sessionRow.updatedAt !== null ? (
                        <span className="text-xs text-muted-foreground">
                          {relativeTime(sessionRow.updatedAt, i18n.language)}
                        </span>
                      ) : undefined
                    }
                    actions={
                      <CollectionPicker
                        sessionId={sessionRow.sessionId}
                        favorite
                        className="size-6 [&_svg]:size-3.5"
                        onOpenChange={onCollectionOpenChange}
                      />
                    }
                  />
                </div>
              ))}
          </Pane>
          {result?.status === "ready" && !expanded && sessionRows.length > 5 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 justify-start rounded-none border-0 ps-9 pe-3 font-normal text-muted-foreground"
              onClick={(event) => {
                onExpand(event.clientX, event.clientY)
                if (listRef.current === null) throw new Error("Project session list is not mounted")
                listRef.current.focus()
              }}
            >
              {t("actions.showMore")}
            </Button>
          )}
          <Separator />
        </>
      )}
      {directory.status === "ready" && <ProjectPathAction cwd={directory.cwd} onOpened={onOpened} />}
      {directory.status === "loading" && (
        <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
          {t("chat.project.loading")}
        </p>
      )}
      {directory.status === "failed" && (
        <div className="px-3 py-2">
          <p role="alert" className="text-sm text-muted-foreground">
            {directory.error}
          </p>
          <Button variant="ghost" size="sm" onClick={directory.retry}>
            {t("actions.retry")}
          </Button>
        </div>
      )}
      <Separator />
      <Button
        variant="ghost"
        size="sm"
        className="justify-start gap-2 rounded-none border-0 px-3 font-normal"
        onClick={onNewChat}
      >
        <PlusIcon />
        {t("sidebar.newChat")}
      </Button>
      {cwd !== null &&
        (confirmingDelete ? (
          <div className="space-y-2 px-3 pt-1 pb-2">
            <p className="text-xs leading-5 text-muted-foreground">
              {t("chat.project.deleteDetail", {
                count: result?.status === "ready" ? result.sessionRows.length : 0
              })}
            </p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={deleting} onClick={() => setConfirmingDelete(false)}>
                {t("actions.cancel")}
              </Button>
              <Button size="sm" variant="destructive" disabled={deleting} onClick={() => void deleteProject()}>
                {t("sidebar.delete")}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="justify-start gap-2 rounded-none border-0 px-3 font-normal text-destructive hover:text-destructive"
            onClick={() => setConfirmingDelete(true)}
          >
            <Trash2Icon />
            {t("chat.project.delete")}
          </Button>
        ))}
    </>
  )
}
