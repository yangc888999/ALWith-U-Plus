/**
 * SessionSidebar — U's sidebar: header navigation and the account footer. The chat list itself is
 * `@alwith/module-chat`'s SessionList, whose rows carry U's collection and drive actions in their
 * hover cards. 收藏 / 活动 (and 资料库 when Drive is on) live in the window title bar, so the panel
 * is always the conversation list unless one of those is open.
 */

import {
  groupSessions,
  HoverInfoAction,
  NavigationItemButton,
  NavigationStack,
  projectName,
  QUICK_CHATS_GROUP,
  SessionList,
  type SessionListExpansion,
  SessionRow,
  VirtualSessionRows
} from "@alwith/module-chat/session-list"
import { ScrollArea } from "@base-ui/react/scroll-area"
import {
  BlocksIcon,
  BoxesIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CirclePlusIcon,
  ClockIcon,
  CloudIcon,
  FolderIcon,
  FolderMinusIcon,
  LayoutGridIcon,
  type LucideIcon,
  MessageCircleIcon,
  PanelLeftDashedIcon,
  PanelLeftIcon,
  PlusIcon,
  PuzzleIcon,
  SearchIcon,
  SettingsIcon,
  SmartphoneIcon,
  SparklesIcon,
  UsersIcon
} from "lucide-react"
import type { CSSProperties, ReactNode } from "react"
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"

import type { SessionSummary } from "@/agent/client"
import { Pane } from "@/components/alwith-ui/pane"
import { ShortcutHint } from "@/components/alwith-ui/shortcut-hint"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Separator } from "@/components/ui/separator"
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader } from "@/components/ui/sidebar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ProjectSessionPopover } from "@/features/chat/project-session-popover"
import { AddToCollectionAction } from "@/features/collection/collection-menu"
import { CollectionPanel } from "@/features/collection/collection-panel"
import { dispatchCollection, reportCollection } from "@/features/collection/store"
import { useDriveVisible } from "@/features/drive/use-drive-visible"
import { GroupPanel } from "@/features/groups/group-panel"
import { GuideButton } from "@/features/guide/guide-button"
import {
  type MainScreen,
  SidebarRailContext,
  SidebarToggleContext
} from "@/features/layout/components/main-sidebar-layout"
import type { WorkbenchPage } from "@/features/layout/components/workbench-features"
import { useDisplayProfile } from "@/features/profile/use-display-profile"
import { UpdateStatusButton } from "@/features/updater/components/update-status-button"
import { usePreviewExtension } from "@/features/workspace/preview-extension"
import { automationSessionRows, automationTitleOf, subscribeAutomationSessionRows } from "@/lib/automation-sessions"
import { useApp } from "@/lib/client"
import { isGroupDirectory } from "@/lib/groups"
import { isTemporaryChatDir, quickChatRoot, subscribeQuickChatRoot } from "@/lib/quick-chat"
import { cn } from "@/lib/utils"
import { openSettingsWindow, toggleSettingsWindow } from "@/lib/window-manager"

import { ActivityPanel } from "./activity-panel"
import { pendingChatGroup, type PendingChatRow } from "./pending-chat"
import { PendingChatButton } from "./pending-chat-button"
import { SessionListHostProvider, SessionListRows } from "./session-list-host"
import { SidebarAccountMenu } from "./sidebar-account-menu"
import { SidebarMenuRow } from "./sidebar-menu-row"
import { useSessionsUiStore } from "./store"
import { TitleBarLeadingActions } from "./title-bar-leading"
import { useActivityNotification } from "./use-activity-notification"

/** U's own hover-card actions on a session row: collections and group membership. */
function SessionRowActions({ sessionRow, collectionId }: { sessionRow: SessionSummary; collectionId?: string }) {
  const { t } = useTranslation()
  return (
    <>
      <AddToCollectionAction sessionId={sessionRow.sessionId} allowRemove={collectionId === undefined} />
      {collectionId !== undefined && (
        <HoverInfoAction
          icon={<FolderMinusIcon />}
          label={t("collection.removeFromGroup")}
          onClick={() =>
            reportCollection(dispatchCollection({ type: "remove", collectionId, sessionId: sessionRow.sessionId }))
          }
        />
      )}
    </>
  )
}

const SECTION_PREVIEW_ROWS = 3
const SECTION_LIMITS = { chats: 3, projects: 10, automation: 5 } as const
type SessionSection = keyof typeof SECTION_LIMITS
const PROJECT_SESSION_ROWS = 50

function previewCount(kind: SessionSection, count: number): number {
  const limit = SECTION_LIMITS[kind]
  return count > limit && kind !== "projects" ? SECTION_PREVIEW_ROWS : Math.min(count, limit)
}

function SidebarListSection({
  kind, label, icon: Icon, count, showCount = true, collapsed, onToggle, showAll, setShowAll, hint, add, children
}: {
  kind: SessionSection
  label: string
  icon: LucideIcon
  count: number
  showCount?: boolean
  collapsed: boolean
  onToggle: () => void
  showAll: boolean
  setShowAll: (value: boolean) => void
  hint?: string
  add?: { label: string; onClick: () => void }
  children?: (viewport: HTMLDivElement | null) => ReactNode
}) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const headingId = useId()
  const contentId = useId()
  const { t } = useTranslation()
  const previewRows = previewCount(kind, count)
  const hiddenCount = count - previewRows
  const hasOverflow = !collapsed && showCount && hiddenCount > 0
  const accessibleLabel = showCount ? `${label} (${count})` : label
  const headingIcon = <Icon aria-hidden="true" className="size-4 shrink-0" />
  const headingCount = showCount && <span className="sidebar-session-count shrink-0" dir="ltr">({count})</span>
  useLayoutEffect(() => {
    if (!showAll || kind !== "projects" || viewport === null) return
    const firstExtra = viewport.querySelector("[data-sidebar-extra-project]")
    if (firstExtra) viewport.scrollTop += firstExtra.getBoundingClientRect().top - viewport.getBoundingClientRect().top
  }, [kind, showAll, viewport])
  return (
    <section
      aria-labelledby={headingId}
      data-sidebar-section={kind}
      className="sidebar-session-section"
      style={{ "--sidebar-session-preview-rows": Math.max(1, previewRows) } as CSSProperties}
    >
      <div className="sidebar-session-heading" data-sidebar-section-heading="">
        <h2 id={headingId} aria-label={accessibleLabel} className="min-w-0 flex-1 font-medium">
          {children ? (
            <NavigationItemButton
              className="sidebar-session-label"
              aria-label={accessibleLabel}
              aria-controls={contentId}
              aria-expanded={!collapsed}
              onClick={() => {
                if (!collapsed && showAll) setShowAll(false)
                onToggle()
              }}
              title={hint}
            >
              {headingIcon}
              <span className="truncate">{label}</span>
              <ChevronRightIcon
                data-sidebar-section-disclosure=""
                aria-hidden="true"
                className={cn("size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100", !collapsed && "rotate-90")}
              />
              {headingCount}
            </NavigationItemButton>
          ) : (
            <span className="sidebar-session-label text-sm" title={hint}>
              {headingIcon}
              <span className="truncate">{label}</span>
              {headingCount}
            </span>
          )}
        </h2>
        {add && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="me-1 size-6 shrink-0"
            data-quick-chat-new={kind === "chats" ? "" : undefined}
            data-project-new={kind === "projects" ? "" : undefined}
            aria-label={add.label}
            title={add.label}
            onClick={add.onClick}
          >
            <PlusIcon />
          </Button>
        )}
      </div>
      <div id={contentId} hidden={collapsed || !children} className="sidebar-session-section-body">
        {!collapsed && children && (
          <Pane className="session-list-scroll sidebar-session-pane" viewportRef={setViewport} viewportClassName="ps-2 pe-0">
            <ScrollArea.Content render={<NavigationStack />} style={{ minWidth: 0 }}>
              {children(viewport)}
            </ScrollArea.Content>
          </Pane>
        )}
      </div>
      {hasOverflow && (
        <NavigationItemButton
          aria-controls={contentId}
          aria-expanded={showAll}
          className="sidebar-session-more text-sidebar-foreground"
          onClick={() => {
            if (viewport && showAll) viewport.scrollTop = 0
            setShowAll(!showAll)
          }}
        >
          <ChevronDownIcon aria-hidden="true" className={cn("size-3.5 shrink-0", showAll && "rotate-180")} />
          <span className="truncate">
            {showAll ? t("actions.showLess") : t("sidebar.automationShowAll", { count: hiddenCount })}
          </span>
        </NavigationItemButton>
      )}
    </section>
  )
}

function sectionPreview<T>(rows: T[], kind: SessionSection, showAll: boolean): T[] {
  const count = previewCount(kind, rows.length)
  return showAll || rows.length === count ? rows : rows.slice(0, count)
}

/** One icon button in the collapsed-sidebar rail: the header menu rows, reduced to icons. */
type RailDestination = {
  id: string
  label: string
  icon: LucideIcon
  onSelect: () => void
  active?: boolean
}

type SidebarRailItem = {
  id: string
  label: string
  icon: LucideIcon
  active?: boolean
  muted?: boolean
  emphasis?: boolean
  hint?: string
  onSelect: () => void
  /** Sub-entries surfaced in a hover card instead of a plain tooltip; the icon itself still
   *  performs its own (default) action on click. */
  destinations?: RailDestination[]
}

/** The rail's account entry: the user's avatar, clicking straight into 设置 → 账户. */
function RailAvatarButton({ onSelect }: { onSelect: () => void }) {
  const { t } = useTranslation()
  const profile = useDisplayProfile()
  // Avatar.Root context is required even when signed out: the fallback lives inside it.
  const avatar = (
    <Avatar className="size-[26px] after:border-0">
      {profile?.avatarUrl && <AvatarImage src={profile.avatarUrl} alt="" />}
      <AvatarFallback className="bg-sidebar-accent text-xs text-sidebar-foreground">{profile?.initials ?? "?"}</AvatarFallback>
    </Avatar>
  )
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={profile?.displayName ?? t("sidebar.account")}
            onClick={onSelect}
            className="sidebar-rail-button"
          />
        }
      >
        {avatar}
      </TooltipTrigger>
      <TooltipContent side="inline-end">{profile?.displayName ?? t("sidebar.account")}</TooltipContent>
    </Tooltip>
  )
}

function SidebarRailButton({ id, label, icon: Icon, active, muted, emphasis, hint, onSelect, destinations }: SidebarRailItem) {
  const trigger = (
    <Button
      variant="ghost"
      size="icon"
      aria-label={hint ?? label}
      aria-current={active ? "page" : undefined}
      aria-disabled={muted || undefined}
      data-rail-action={id}
      data-rail-emphasis={emphasis || undefined}
      onClick={() => onSelect()}
      className="sidebar-rail-button"
    >
      <Icon aria-hidden="true" size={22} strokeWidth={1.7} absoluteStrokeWidth className="size-[22px]" />
    </Button>
  )
  // Multi-destination entries (工具箱) trade the plain tooltip for a hover card listing the
  // sub-entries; the icon click keeps its own default destination.
  if (destinations !== undefined && destinations.length > 0) {
    return (
      <HoverCard>
        {/* A near-instant 120ms dwell: the card must feel attached to the pointer, and the
            close delay keeps it alive across the seam onto the menu itself. */}
        <HoverCardTrigger render={trigger} delay={120} closeDelay={150} />
        <HoverCardContent
          side="inline-end"
          sideOffset={10}
          data-sidebar-menu-popover=""
          className="w-auto min-w-36 p-1.5"
        >
          <div className="flex flex-col gap-0.5">
            {destinations.map((destination) => {
              const DestinationIcon = destination.icon
              return (
                <button
                  key={destination.id}
                  type="button"
                  onClick={destination.onSelect}
                  className={cn(
                    "flex items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs hover:bg-foreground/5",
                    destination.active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <DestinationIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="truncate">{destination.label}</span>
                </button>
              )
            })}
          </div>
        </HoverCardContent>
      </HoverCard>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger render={trigger} />
      <TooltipContent side="inline-end">{hint ?? label}</TooltipContent>
    </Tooltip>
  )
}

type SessionSidebarProps = {
  pendingDirectory?: string | null
  /** Local click-first row, before the native draft has an id. */
  pendingChat?: PendingChatRow | null
  onSelectPending?: () => void
  screen: MainScreen
  leadingPage: WorkbenchPage
  selectedId: string | null
  onSelect: (sessionRow: SessionSummary) => void
  /** 「新建任务」：打开通用欢迎页，不创建任何目录或会话。 */
  onNewChat: () => void
  /** 「聊天」标题右侧 +：直接创建临时聊天，跳过欢迎页。 */
  onNewQuickChat?: () => void
  /** Creates a project: the user picks a directory first. The header carries the button. */
  onNewProject?: () => void
  onNewProjectChat: (cwd: string | null, collectionId?: string, groupId?: string | null) => void
  /** 查看会议文件: opens a meeting's folder in the four-column workspace without a new chat. */
  onViewFiles?: (directory: string, groupId: string) => void
  onSearch: () => void
  onOpenSettings: () => void
  /** Application-level actions moved to the sidebar footer, matching WorkBuddy's chrome. */
  onOpenWindow?: () => void
  /** Opens Settings on the profile editor (nickname and avatar). */
  onEditProfile?: () => void
  onOpenPlugins: () => void
  /** Opens Settings on the Skills page. */
  onOpenSkills?: () => void
  /** Opens the BI Metrics company app: its installed surface, or the workbench Extensions page when absent. */
  extensionNavigation?: ReactNode
  drivePanel?: ReactNode
  onOpenExtensions: () => void
  /** 定时任务 renders as a page inside the main window, not the settings window. */
  onOpenAutomation: () => void
  /** Generic workbench entry. Opens the overview rather than a remembered detail page. */
  onOpenOverview?: () => void
  /** 拉会's role library lives on the leading screen now, not in Settings. */
  onOpenGroups?: (focusRoles?: boolean) => void
  onSwitchScreen: () => void
}

export function SessionSidebar(props: SessionSidebarProps) {
  return (
    <SessionListHostProvider>
      <SidebarPanels {...props} />
    </SessionListHostProvider>
  )
}

function SidebarPanels({
  pendingDirectory,
  pendingChat,
  onSelectPending,
  screen,
  leadingPage,
  selectedId,
  onSelect,
  onNewChat,
  onNewQuickChat,
  onNewProject,
  onNewProjectChat,
  onViewFiles,
  onSearch,
  onOpenSettings,
  onOpenWindow,
  onEditProfile,
  onOpenPlugins,
  onOpenSkills,
  onOpenExtensions,
  onOpenAutomation,
  onOpenOverview,
  onOpenGroups,
  extensionNavigation,
  drivePanel,
  onSwitchScreen
}: SessionSidebarProps) {
  const { t } = useTranslation()
  // Keep expansion state in the shared in-memory store, as in Desktop; preserve it while the app runs and reset it on restart.
  const revealed = useSessionsUiStore((s) => s.revealed)
  const reveal = useSessionsUiStore((s) => s.reveal)
  const projectOpen = useSessionsUiStore((s) => s.projectOpen)
  const setProjectOpen = useSessionsUiStore((s) => s.setProjectOpen)
  // Sidebar panel (Desktop's activeNavigationItem): session list or activity.
  const view = useSessionsUiStore((s) => s.view)
  const setView = useSessionsUiStore((s) => s.setView)
  const listedSessions = useApp((state) => state.sessionList)
  const listReady = useApp((state) => state.sessionListLoaded)
  const listError = useApp((state) => state.sessionListError)
  const chatRoot = useSyncExternalStore(subscribeQuickChatRoot, quickChatRoot)
  const pending =
    pendingChat ??
    (pendingDirectory === undefined
      ? null
      : { key: "legacy-pending", directory: pendingDirectory, status: "draft" as const })
  const pendingGroup = pending === null ? undefined : pendingChatGroup(pending.directory)
  const showPending =
    pending !== null &&
    !(listReady && pending.sessionId !== undefined && listedSessions.some((row) => row.sessionId === pending.sessionId))
  const pendingRow = showPending ? <PendingChatButton row={pending} onSelect={onSelectPending} /> : null
  useEffect(() => {
    if (pendingGroup == null) return
    const store = useSessionsUiStore.getState()
    if (store.projectOpen.get(pendingGroup) !== true) store.setProjectOpen(new Map(store.projectOpen).set(pendingGroup, true))
  }, [pendingGroup, pending?.key])
  // A meeting belongs to 群聊, never to 项目. The client diverts those rows when the list is built;
  // this filter is the same test applied to rows that were already cached (a restored history, a
  // healed folder, a record still pointing at the Groups root) so an old row cannot resurface here
  // as a project after an update.
  // Scheduled runs are kept out of `sessionList` by the client; their section reads this store.
  const automationRows = useSyncExternalStore(
    subscribeAutomationSessionRows,
    automationSessionRows,
    automationSessionRows
  )
  const sessions = useMemo(() => {
    const taskIds = new Set(automationRows.map((row) => row.sessionId))
    return listedSessions.filter((row) => !taskIds.has(row.sessionId) && !isGroupDirectory(row.cwd))
  }, [automationRows, listedSessions])
  // 收藏 / 活动 are title-bar buttons now; the panel still clears the badge when it is opened.
  useActivityNotification(view)
  const driveVisible = useDriveVisible()
  const closePreviewExtension = usePreviewExtension((state) => state.close)
  const [driveVisited, setDriveVisited] = useState(false)
  useEffect(() => {
    if (!driveVisible && view === "drive") setView("sessions")
    if (!driveVisible) setDriveVisited(false)
    else if (view === "drive") setDriveVisited(true)
  }, [driveVisible, view, setView])
  const startQuickChat = onNewQuickChat ?? onNewChat
  const [allChatsShown, setAllChatsShown] = useState(false)
  const [allProjectsShown, setAllProjectsShown] = useState(false)
  const [allTasksShown, setAllTasksShown] = useState(false)
  const [collapsedSections, setCollapsedSections] = useState<Partial<Record<SessionSection, boolean>>>({})
  const toggleSection = (kind: SessionSection) => {
    setCollapsedSections((current) => ({ ...current, [kind]: !current[kind] }))
  }
  useEffect(() => {
    if (!showPending) return
    const kind = pendingGroup === null ? "chats" : "projects"
    setCollapsedSections((current) => current[kind] ? { ...current, [kind]: false } : current)
  }, [pending?.key, pendingGroup, showPending])
  const { chats, projectGroups } = useMemo(() => {
    const chats: SessionSummary[] = []
    const projects: SessionSummary[] = []
    // Use the same classifier for a pending chat and its native row. The shared module only
    // recognises its built-in roots, not the app's configurable root and timestamp folders.
    for (const row of sessions) (isTemporaryChatDir(row.cwd) ? chats : projects).push(row)
    chats.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
    const [, ...projectGroups] = groupSessions(projects)
    return { chats, projectGroups }
  }, [chatRoot, sessions])
  const projectCount = projectGroups.length
  const visibleChats = useMemo(() => sectionPreview(chats, "chats", allChatsShown), [allChatsShown, chats])
  const displayedProjects = useMemo(
    () => sectionPreview(projectGroups, "projects", allProjectsShown),
    [allProjectsShown, projectGroups]
  )
  const displayedSessions = useMemo(() => displayedProjects.flatMap(([, rows]) => rows), [displayedProjects])
  const displayedTasks = sectionPreview(automationRows, "automation", allTasksShown)
  // The collapsed sidebar leaves a one-column icon rail on the leading edge (hosted by the
  // layout); the same header actions run from it, so nothing is unreachable while collapsed.
  const railNode = useContext(SidebarRailContext)
  const sidebarToggle = useContext(SidebarToggleContext)
  const expandSidebar = sidebarToggle?.expand
  const SidebarToggleIcon = sidebarToggle?.docked ? PanelLeftIcon : PanelLeftDashedIcon
  const groupLimits = useMemo(() => {
    return new Map(projectGroups.map(([cwd]) => [cwd, PROJECT_SESSION_ROWS]))
  }, [projectGroups])
  const projectExpansion = useMemo(() => ({
    open: new Map(projectOpen).set(QUICK_CHATS_GROUP, false),
    revealed: new Map([...groupLimits, ...revealed])
  }), [groupLimits, projectOpen, revealed])
  const setGroupOpen = (cwd: string, open: boolean) => {
    setProjectOpen(new Map(useSessionsUiStore.getState().projectOpen).set(cwd, open))
  }

  const expansion: SessionListExpansion = {
    ...projectExpansion,
    setOpen: setGroupOpen,
    reveal: (cwd) => reveal(cwd, Number.POSITIVE_INFINITY),
    limits: groupLimits,
    // "收起显示" puts a group back to the rows it started with.
    collapse: (cwd) => reveal(cwd, PROJECT_SESSION_ROWS),
    // This sidebar's scoped store already supplies its capped project list.
    allProjects: true,
    showAllProjects: () => setAllProjectsShown(true)
  }

  const renderRow = (
    sessionRow: SessionSummary,
    onHoverCardOpenChange: (open: boolean) => void,
    collectionId?: string
  ) => (
    <SessionRow
      key={sessionRow.sessionId}
      onHoverCardOpenChange={onHoverCardOpenChange}
      sessionRow={sessionRow}
      active={sessionRow.sessionId === selectedId}
      onSelect={onSelect}
      actions={<SessionRowActions sessionRow={sessionRow} collectionId={collectionId} />}
    />
  )

  // View-based destinations live inside the panel itself. While the panel is collapsed they
  // also bring it back, otherwise the view would switch behind an invisible column.
  const openWithSidebar = (next: "sessions" | "drive" | "groups"): void => {
    // The home surface is strictly four columns: sidebar, chat, preview and files. Any
    // preview-extension child webview must be torn down before returning to sessions; otherwise
    // the native BI child can survive the canvas switch and remain visible on another monitor.
    if (next !== "sessions") closePreviewExtension()
    setView(next)
    if (sidebarToggle?.docked !== true) sidebarToggle?.toggle()
  }

  const railTools: SidebarRailItem[] = [
    {
      id: "toolbox",
      label: t("sidebar.toolbox"),
      icon: LayoutGridIcon,
      // The icon opens the workbench overview; the hover card still jumps directly to
      // 插件 / 扩展 / 技能 when the reader already knows the destination.
      onSelect: onOpenOverview ?? onOpenSkills ?? onOpenPlugins,
      destinations: [
        {
          id: "plugins",
          label: t("sidebar.plugins"),
          icon: PuzzleIcon,
          onSelect: onOpenPlugins,
          active: screen === "leading" && leadingPage === "plugins"
        },
        {
          id: "extensions",
          label: t("sidebar.extensions"),
          icon: BlocksIcon,
          onSelect: onOpenExtensions,
          active: screen === "leading" && leadingPage === "extensions"
        },
        {
          id: "skills",
          label: t("settings.skills"),
          icon: SparklesIcon,
          onSelect: () => onOpenSkills?.(),
          active: screen === "leading" && leadingPage !== "plugins" && leadingPage !== "extensions"
        }
      ]
    },
    {
      id: "automation",
      label: t("settings.automation"),
      icon: ClockIcon,
      active: screen === "leading" && leadingPage === "automation",
      onSelect: () => (screen === "leading" && leadingPage === "automation" ? onSwitchScreen() : onOpenAutomation())
    },
    {
      id: "drive",
      label: t("sidebar.driveLibrary"),
      icon: CloudIcon,
      active: view === "drive",
      muted: !driveVisible,
      hint: driveVisible ? undefined : t("sidebar.driveNeedsAccount"),
      onSelect: () => {
        if (!driveVisible) {
          void openSettingsWindow("account")
          return
        }
        closePreviewExtension()
        openWithSidebar(view === "drive" ? "sessions" : "drive")
      }
    },
    {
      id: "groups",
      label: t("sidebar.groups"),
      icon: UsersIcon,
      active: view === "groups",
      onSelect: () => openWithSidebar(view === "groups" ? "sessions" : "groups")
    }
  ]
  const activeSession = screen === "main" && view === "sessions"
    ? sessions.find((row) => row.sessionId === selectedId)
    : undefined
  const quickChatActive = activeSession !== undefined && isTemporaryChatDir(activeSession.cwd)
  const railWorkspaces: SidebarRailItem[] = [
    // 聊天 and 项目 are sections of the session list, not separate views: the rail entries
    // bring the panel back with the list showing, mirroring the two headings they name.
    {
      id: "chats",
      label: t("sidebar.quickChats"),
      icon: MessageCircleIcon,
      active: quickChatActive,
      // Switching back to the home session list must tear down the native preview child first.
      // Otherwise `online-bi-embed` remains a separate top-level window and can be left on the
      // other monitor even though the main canvas is now showing chat.
      onSelect: () => {
        closePreviewExtension()
        expandSidebar?.()
        openWithSidebar("sessions")
        setCollapsedSections((current) => ({ ...current, chats: false }))
      }
    },
    {
      id: "projects",
      label: t("sidebar.projects"),
      icon: FolderIcon,
      active: activeSession !== undefined && !quickChatActive,
      onSelect: () => {
        closePreviewExtension()
        expandSidebar?.()
        openWithSidebar("sessions")
        setCollapsedSections((current) => ({ ...current, projects: false }))
      }
    }
  ]

  return (
    <>
      {railNode !== null &&
        createPortal(
          <nav className="sidebar-rail-navigation" aria-label={t("sidebar.leadingNavigation")}>
            <div className="sidebar-rail-group">
              {expandSidebar !== undefined && (
                <SidebarRailButton
                  id="rail-expand-sidebar"
                  label={t("sidebar.pin")}
                  icon={ChevronRightIcon}
                  onSelect={expandSidebar}
                />
              )}
              <SidebarRailButton
                id="new-task"
                label={t("sidebar.newTask")}
                icon={PlusIcon}
                onSelect={onNewChat}
                emphasis
              />
            </div>
            <div className="sidebar-rail-scroll">
              <div className="sidebar-rail-group sidebar-rail-section">
                {railTools.map((item) => <SidebarRailButton key={item.id} {...item} />)}
              </div>
              <div className="sidebar-rail-group sidebar-rail-section">
                {railWorkspaces.map((item) => <SidebarRailButton key={item.id} {...item} />)}
              </div>
            </div>
            <div className="sidebar-rail-group sidebar-rail-footer">
              {/* Avatar and gear toggle Settings: a second click hides the window again. */}
              <RailAvatarButton onSelect={() => void toggleSettingsWindow("account")} />
              <SidebarRailButton
                id="rail-settings"
                label={t("sidebar.settings")}
                icon={SettingsIcon}
                onSelect={() => void toggleSettingsWindow("general")}
              />
            </div>
          </nav>,
          railNode
        )}
      <Sidebar
        collapsible="none"
        // Keep spacing aligned with the panel's pixel gutters when WebKit clamps rem-based fonts at low zoom.
        className="h-full min-h-0 shrink-0 bg-transparent [--navigation-row-height:30px] [--spacing:4px]"
      >
        <SidebarHeader className="shrink-0 gap-1 p-1 px-2" data-tauri-drag-region="deep">
          <div className="sidebar-top-chrome flex h-8 items-center gap-0.5 px-1" data-tauri-drag-region="deep">
            <span className="min-w-0 flex-1" data-tauri-drag-region="deep" />
            {sidebarToggle !== null && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      role="switch"
                      aria-label={t(sidebarToggle.docked ? "sidebar.unpin" : "sidebar.pin")}
                      aria-checked={sidebarToggle.docked}
                      onClick={sidebarToggle.toggle}
                    >
                      <SidebarToggleIcon />
                    </Button>
                  }
                />
                <TooltipContent>{t(sidebarToggle.docked ? "sidebar.unpin" : "sidebar.pin")}</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button variant="ghost" size="icon-sm" aria-label={t("sidebar.search")} onClick={onSearch}>
                    <SearchIcon />
                  </Button>
                }
              />
              <TooltipContent>
                <ShortcutHint label={t("sidebar.search")} shortcut="CmdOrCtrl+K" />
              </TooltipContent>
            </Tooltip>
          </div>
          <div className="flex h-8 items-center gap-0.5 px-1" data-tauri-drag-region="deep">
            <span className="flex min-w-0 flex-1 items-center gap-1.5" data-tauri-drag-region="deep">
              <span className="truncate text-sm font-semibold">{t("app.wordmark")}</span>
              {/* The edition reads as a badge, not as part of the name: red pill, white lettering. */}
              <span
                data-brand-badge
                className="inline-flex h-4 shrink-0 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] leading-none font-semibold text-white"
              >
                {t("app.plus")}
              </span>
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <SidebarMenuRow label={t("sidebar.newTask")} icon={CirclePlusIcon} onPrimary={onNewChat} />
            <SidebarMenuRow
              label={t("sidebar.toolbox")}
              icon={BoxesIcon}
              active={screen === "leading"}
              onPrimary={onOpenOverview ?? onOpenSkills ?? onOpenPlugins}
              destinations={[
                {
                  id: "plugins",
                  label: t("sidebar.plugins"),
                  icon: PuzzleIcon,
                  onSelect: onOpenPlugins,
                  active: screen === "leading" && leadingPage === "plugins"
                },
                {
                  id: "extensions",
                  label: t("sidebar.extensions"),
                  icon: BlocksIcon,
                  onSelect: onOpenExtensions,
                  active: screen === "leading" && leadingPage === "extensions"
                },
                {
                  id: "skills",
                  label: t("settings.skills"),
                  icon: SparklesIcon,
                  onSelect: () => onOpenSkills?.()
                }
              ]}
            />
            {/* 定时任务：主窗口内的一页，像 WorkBuddy 一样就地展开，不再跳设置窗口。 */}
            <SidebarMenuRow
              label={t("settings.automation")}
              icon={CalendarClockIcon}
              active={screen === "leading" && leadingPage === "automation"}
              onPrimary={() =>
                screen === "leading" && leadingPage === "automation" ? onSwitchScreen() : onOpenAutomation()
              }
            />
            {/* Kept in place without an account: hiding it made a working destination look broken.
              Dimmed, with the reason on hover, and a click lands on the page that can fix it —
              opening the panel itself would only show a wall of failed requests. */}
            <SidebarMenuRow
              label={t("sidebar.driveLibrary")}
              icon={CloudIcon}
              active={view === "drive"}
              muted={!driveVisible}
              hint={driveVisible ? undefined : t("sidebar.driveNeedsAccount")}
              onPrimary={() => {
                if (!driveVisible) {
                  void openSettingsWindow("account")
                  return
                }
                closePreviewExtension()
                setView(view === "drive" ? "sessions" : "drive")
              }}
            />
            {/* 群 is its own destination: a discussion has its own project, its own document and
              its own roster, so it gets a panel instead of a folder in the session list. */}
            <SidebarMenuRow
              label={t("sidebar.groups")}
              icon={UsersIcon}
              active={view === "groups"}
              onPrimary={() => setView(view === "groups" ? "sessions" : "groups")}
            />
          </div>
          {extensionNavigation}
          {view !== "sessions" && (
            <div className="flex min-w-0 items-center gap-1">
              <SidebarMenuRow label={t("sidebar.quickChats")} icon={MessageCircleIcon} onPrimary={() => setView("sessions")} />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="me-1 size-6 shrink-0"
                data-quick-chat-new=""
                aria-label={t("sidebar.newChatFromHeader")}
                title={t("sidebar.newChatFromHeader")}
                onClick={startQuickChat}
              >
                <PlusIcon />
              </Button>
            </div>
          )}
        </SidebarHeader>
        <SidebarContent className="session-list-content gap-0 overflow-hidden px-0 py-1">
          {driveVisible && (driveVisited || view === "drive") && (
            <div
              hidden={view !== "drive"}
              className={cn("mx-2 min-h-0 flex-1 flex-col", view === "drive" ? "flex" : "hidden")}
            >
              {drivePanel}
            </div>
          )}
          <div
            className="contents select-none"
            // Session rows are chrome, not document text: suppress WebKit's native
            // "Look Up / Translate / Copy / Services" menu on right click. Inputs keep their menu.
            onContextMenu={(event) => {
              const target = event.target as HTMLElement | null
              if (!target?.closest("input, textarea, [contenteditable='true']")) event.preventDefault()
            }}
          >
            {view === "drive" ? null : view === "groups" ? (
              <GroupPanel
                onSelect={onSelect}
                onNewChat={(cwd, groupId) => onNewProjectChat(cwd, undefined, groupId ?? null)}
                onViewFiles={onViewFiles}
                onManageRoles={() => onOpenGroups?.(true)}
              />
            ) : view === "collections" ? (
              <CollectionPanel
                renderRow={renderRow}
                onSelect={onSelect}
                onNewChat={(id) => onNewProjectChat(null, id)}
              />
            ) : view === "activity" ? (
              <ActivityPanel selectedId={selectedId} onSelect={onSelect} />
            ) : (
              <div className="sidebar-session-sections">
                <SidebarListSection
                  kind="chats"
                  label={t("sidebar.quickChats")}
                  icon={MessageCircleIcon}
                  count={chats.length}
                  showCount={listReady}
                  collapsed={collapsedSections.chats === true}
                  onToggle={() => toggleSection("chats")}
                  showAll={allChatsShown}
                  setShowAll={setAllChatsShown}
                  add={{ label: t("sidebar.newChatFromHeader"), onClick: startQuickChat }}
                >
                  {((listReady && chats.length > 0) || (pendingGroup === null && showPending)) ? (viewport) => (
                    <>
                      {pendingGroup === null && pendingRow}
                      {listReady && <VirtualSessionRows sessionRows={visibleChats} viewport={viewport} renderRow={renderRow} />}
                    </>
                  ) : undefined}
                </SidebarListSection>
                <SidebarListSection
                  kind="projects"
                  label={t("sidebar.projects")}
                  icon={FolderIcon}
                  count={projectCount}
                  showCount={listReady}
                  collapsed={collapsedSections.projects === true}
                  onToggle={() => toggleSection("projects")}
                  showAll={allProjectsShown}
                  setShowAll={setAllProjectsShown}
                  add={onNewProject && { label: t("sidebar.newProject"), onClick: onNewProject }}
                >
                  {(!listReady || listError !== null || projectCount > 0 || (showPending && typeof pendingGroup === "string")) ? (viewport) => (
                    <>
                      {showPending && typeof pendingGroup === "string" &&
                        (!listReady || !projectGroups.some(([cwd]) => cwd === pendingGroup)) && (
                          <div>
                            <div data-sidebar-project-name="" className="px-2 py-1 font-medium">{projectName(pendingGroup)}</div>
                            {pendingRow}
                          </div>
                        )}
                      <SessionListRows rows={displayedSessions}>
                        <SessionList
                          selectedId={selectedId}
                          onSelect={onSelect}
                          viewport={viewport}
                          expansion={expansion}
                          wrapGroupHeader={(cwd, header) => cwd === null ? null : (
                            <>
                              {cwd === projectGroups[SECTION_LIMITS.projects]?.[0] && <span data-sidebar-extra-project="" />}
                              <ProjectSessionPopover
                                cwd={cwd}
                                pendingChat={cwd === pendingGroup ? pending : null}
                                onSelectPending={onSelectPending}
                                trigger={header}
                                onSelect={onSelect}
                                onNewChat={() => onNewProjectChat(cwd)}
                                showSessions={false}
                                onExitProject={onNewChat}
                              />
                              {cwd === pendingGroup && pendingRow}
                            </>
                          )}
                          rowActions={(sessionRow) => <SessionRowActions sessionRow={sessionRow} />}
                        />
                      </SessionListRows>
                    </>
                  ) : undefined}
                </SidebarListSection>
                <SidebarListSection
                  kind="automation"
                  label={t("sidebar.automationRuns")}
                  icon={ClockIcon}
                  hint={t("sidebar.automationHint")}
                  count={automationRows.length}
                  collapsed={collapsedSections.automation === true}
                  onToggle={() => toggleSection("automation")}
                  showAll={allTasksShown}
                  setShowAll={setAllTasksShown}
                >
                  {displayedTasks.length > 0 ? (viewport) => (
                    <div data-automation-runs="">
                      <VirtualSessionRows
                        sessionRows={displayedTasks}
                        viewport={viewport}
                        renderRow={(row, onHover) => renderRow({ ...row, title: automationTitleOf(row.title) ?? row.title }, onHover)}
                      />
                    </div>
                  ) : undefined}
                </SidebarListSection>
              </div>
            )}
          </div>
        </SidebarContent>
        <SidebarFooter className="pointer-events-auto relative z-50 shrink-0 gap-1 p-1 px-2 [-webkit-app-region:no-drag]">
          <UpdateStatusButton />
          {onOpenWindow !== undefined && (
            <div className="flex h-8 items-center justify-end" data-sidebar-global-actions>
              <TitleBarLeadingActions onOpenWindow={onOpenWindow} />
            </div>
          )}
          {/* Hairline between the navigation rows above and the account block: identity is not
            another destination in the list. */}
          <Separator className="mx-1 my-1" />
          <div className="sidebar-footer-actions flex h-8 items-center gap-1">
            <div className="min-w-0 flex-1">
              <SidebarAccountMenu onOpenSettings={onOpenSettings} onEditProfile={onEditProfile} />
            </div>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("mobile.connectButton")}
                    onClick={() => void openSettingsWindow("mobile")}
                  >
                    <SmartphoneIcon />
                  </Button>
                }
              />
              <TooltipContent side="inline-end">{t("mobile.connectButton")}</TooltipContent>
            </Tooltip>
            <GuideButton />
          </div>
        </SidebarFooter>
      </Sidebar>
    </>
  )
}
