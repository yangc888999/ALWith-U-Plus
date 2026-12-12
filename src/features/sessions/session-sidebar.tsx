/**
 * SessionSidebar — U's sidebar: header navigation and the account footer. The chat list itself is
 * `@alwith/module-chat`'s SessionList, whose rows carry U's collection and drive actions in their
 * hover cards. 收藏 / 活动 (and 资料库 when Drive is on) live in the window title bar, so the panel
 * is always the conversation list unless one of those is open.
 */

import {
  groupSessions,
  HoverInfoAction,
  isQuickChatDirectory,
  NavigationItemButton,
  NavigationStack,
  projectName,
  QUICK_CHATS_GROUP,
  SessionList,
  type SessionListExpansion,
  SessionRow
} from "@alwith/module-chat/session-list"
import { ScrollArea } from "@base-ui/react/scroll-area"
import {
  BlocksIcon,
  BoxesIcon,
  CalendarClockIcon,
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
import type { ReactNode } from "react"
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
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

const SIDEBAR_SECTION_LIMIT = 10
type SidebarSection = "projects" | "automation"

/** Keep an explicitly selected older conversation reachable without lifting the whole preview cap. */
function sectionPreview<T>(rows: T[], expanded: boolean, pinned: (row: T) => boolean): T[] {
  if (expanded || rows.length <= SIDEBAR_SECTION_LIMIT) return rows
  const keep = rows.slice(SIDEBAR_SECTION_LIMIT).filter(pinned)
  return [...rows.slice(0, SIDEBAR_SECTION_LIMIT - keep.length), ...keep]
}

function SectionOverflow({ count, expanded, onChange }: { count: number; expanded: boolean; onChange: (open: boolean) => void }) {
  const { t } = useTranslation()
  if (count <= SIDEBAR_SECTION_LIMIT) return null
  return (
    <NavigationItemButton
      type="button"
      aria-expanded={expanded}
      className="text-xs text-muted-foreground"
      onClick={() => onChange(!expanded)}
    >
      <ChevronRightIcon aria-hidden="true" className={cn("size-3.5 shrink-0", expanded && "rotate-90")} />
      {expanded ? t("actions.showLess") : t("sidebar.automationShowAll", { count: count - SIDEBAR_SECTION_LIMIT })}
    </NavigationItemButton>
  )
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
  const revealMany = useSessionsUiStore((s) => s.revealMany)
  const projectOpen = useSessionsUiStore((s) => s.projectOpen)
  const setProjectOpen = useSessionsUiStore((s) => s.setProjectOpen)
  // Sidebar panel (Desktop's activeNavigationItem): session list or activity.
  const view = useSessionsUiStore((s) => s.view)
  const setView = useSessionsUiStore((s) => s.setView)
  const listedSessions = useApp((state) => state.sessionList)
  const listReady = useApp((state) => state.sessionListLoaded)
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
    if (pendingGroup === undefined) return
    const key = pendingGroup ?? QUICK_CHATS_GROUP
    const store = useSessionsUiStore.getState()
    if (store.projectOpen.get(key) !== true) store.setProjectOpen(new Map(store.projectOpen).set(key, true))
  }, [pendingGroup, pending?.key])
  // A meeting belongs to 群聊, never to 项目. The client diverts those rows when the list is built;
  // this filter is the same test applied to rows that were already cached (a restored history, a
  // healed folder, a record still pointing at the Groups root) so an old row cannot resurface here
  // as a project after an update.
  const sessions = useMemo(() => listedSessions.filter((row) => !isGroupDirectory(row.cwd)), [listedSessions])
  // Scheduled runs are kept out of `sessionList` by the client; their section reads this store.
  const automationRows = useSyncExternalStore(
    subscribeAutomationSessionRows,
    automationSessionRows,
    automationSessionRows
  )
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
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const [quickChatHeading, setQuickChatHeading] = useState<HTMLDivElement | null>(null)
  const showSessionList = view === "sessions"
  const startQuickChat = onNewQuickChat ?? onNewChat
  const [allProjectsShown, setAllProjectsShown] = useState(false)
  const [allTasksShown, setAllTasksShown] = useState(false)
  const [tasksOpen, setTasksOpen] = useState(true)
  const [scrollSection, setScrollSection] = useState<SidebarSection | null>(null)
  const projectGroups = useMemo(() => groupSessions(sessions), [sessions])
  const projectCount = projectGroups.length - 1
  const selectedProject = sessions.find((row) => row.sessionId === selectedId)?.cwd
  const displayedProjects = useMemo(
    () => sectionPreview(projectGroups.slice(1), allProjectsShown, ([cwd]) => cwd === selectedProject || cwd === pendingGroup),
    [allProjectsShown, pendingGroup, projectGroups, selectedProject]
  )
  const displayedSessions = useMemo(
    () => projectCount <= SIDEBAR_SECTION_LIMIT || allProjectsShown
      ? sessions
      : [...(projectGroups[0]?.[1] ?? []), ...displayedProjects.flatMap(([, rows]) => rows)],
    [allProjectsShown, displayedProjects, projectCount, projectGroups, sessions]
  )
  const displayedTasks = sectionPreview(automationRows, allTasksShown, (row) => row.sessionId === selectedId)
  const selectedTask = automationRows.some((row) => row.sessionId === selectedId)
  useEffect(() => {
    if (selectedTask) setTasksOpen(true)
  }, [selectedTask, selectedId])

  useEffect(() => {
    if (scrollSection === null || !showSessionList || !viewport) return
    const anchor = viewport.querySelector(`[data-sidebar-section="${scrollSection}"]`)
    if (!anchor && !listReady && scrollSection === "projects") return
    if (anchor) viewport.scrollTop += anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    setScrollSection(null)
  }, [scrollSection, showSessionList, viewport, listReady])

  const jumpToSection = (section: SidebarSection): void => {
    setView("sessions")
    setScrollSection(section)
  }

  const showTasks = (): void => {
    const anchor = viewport?.querySelector('[data-sidebar-section="automation"]')
    if (showSessionList && tasksOpen && viewport && anchor) {
      const top = anchor.getBoundingClientRect().top
      const bounds = viewport.getBoundingClientRect()
      if (top >= bounds.top - 1 && top <= bounds.bottom) {
        setTasksOpen(false)
        return
      }
    }
    setTasksOpen(true)
    jumpToSection("automation")
  }
  // The collapsed sidebar leaves a one-column icon rail on the leading edge (hosted by the
  // layout); the same header actions run from it, so nothing is unreachable while collapsed.
  const railNode = useContext(SidebarRailContext)
  const sidebarToggle = useContext(SidebarToggleContext)
  const expandSidebar = sidebarToggle?.expand
  const SidebarToggleIcon = sidebarToggle?.docked ? PanelLeftIcon : PanelLeftDashedIcon
  // 会话 previews three rows; a project lists its recent conversations, with the rest behind its
  // own "Show all" (lazy disclosure at the UI level so a project with hundreds of sessions still
  // paints instantly instead of mounting every row at once).
  const QUICK_CHAT_ROWS = 3
  const PROJECT_SESSION_ROWS = 50
  // Show three quick chats; a project folder starts closed and reveals its recent rows on open.
  const expansionInitialized = useRef(false)
  useEffect(() => {
    if (expansionInitialized.current || sessions.length === 0) return
    expansionInitialized.current = true
    // Seed the groups this mount has never seen and leave the rest alone. The store is the
    // authority: a sidebar that remounts (main ⇄ 负一屏) used to flatten every project back to
    // collapsed, throwing away what the reader had just opened.
    const store = useSessionsUiStore.getState()
    const open = new Map(store.projectOpen)
    const entries: Array<[string, number]> = []
    // Batch initial limits so the sidebar re-renders once instead of once per project.
    if (!open.has(QUICK_CHATS_GROUP)) open.set(QUICK_CHATS_GROUP, true)
    if (!store.revealed.has(QUICK_CHATS_GROUP)) entries.push([QUICK_CHATS_GROUP, QUICK_CHAT_ROWS])
    for (const row of sessions) {
      if (isQuickChatDirectory(row.cwd ?? "")) continue
      if (!store.revealed.has(row.cwd)) entries.push([row.cwd, PROJECT_SESSION_ROWS])
      // Projects start COLLAPSED: opening every project to PROJECT_SESSION_ROWS rows at once made
      // the first paint mount ~50×N rows and feel slow. Collapsing keeps the initial DOM tiny; the
      // per-group lazy cap (limits/collapse) still applies once a project is expanded.
      if (!open.has(row.cwd)) open.set(row.cwd, false)
    }
    if (entries.length > 0) revealMany(entries)
    setProjectOpen(open)
  }, [revealMany, sessions])

  const groupLimits = useMemo(() => {
    const limits = new Map<string, number>([[QUICK_CHATS_GROUP, QUICK_CHAT_ROWS]])
    for (const row of sessions) {
      if (!isQuickChatDirectory(row.cwd ?? "")) limits.set(row.cwd, PROJECT_SESSION_ROWS)
    }
    return limits
  }, [sessions])

  const expansion: SessionListExpansion = {
    open: projectOpen,
    setOpen: (cwd, open) => setProjectOpen(new Map(projectOpen).set(cwd, open)),
    revealed,
    reveal: (cwd) => reveal(cwd, Number.POSITIVE_INFINITY),
    limits: groupLimits,
    // "收起显示" puts a group back to the rows it started with.
    collapse: (cwd) => reveal(cwd, groupLimits.get(cwd) ?? QUICK_CHAT_ROWS),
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
  const quickChatActive = activeSession !== undefined && isQuickChatDirectory(activeSession.cwd ?? "")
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
        setScrollSection("projects")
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
          <div data-sidebar-fixed-chats="" className="flex min-w-0 items-center gap-1">
            <div ref={setQuickChatHeading} className="min-w-0 flex-1">
              {(!showSessionList || !listReady) && (
                <SidebarMenuRow
                  label={t("sidebar.quickChats")}
                  icon={MessageCircleIcon}
                  onPrimary={() => setView("sessions")}
                />
              )}
            </div>
            <Button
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
          <div data-sidebar-fixed-projects="" className="flex min-w-0 items-center gap-1">
            <div className="min-w-0 flex-1">
              <SidebarMenuRow
                label={`${t("sidebar.projects")} (${projectCount})`}
                icon={FolderIcon}
                onPrimary={() => jumpToSection("projects")}
              />
            </div>
            {onNewProject && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="me-1 size-6 shrink-0"
                data-project-new=""
                aria-label={t("sidebar.newProject")}
                title={t("sidebar.newProject")}
                onClick={onNewProject}
              >
                <PlusIcon />
              </Button>
            )}
          </div>
          {automationRows.length > 0 && (
            <div data-sidebar-fixed-automation="">
              <NavigationItemButton
                type="button"
                className="flex w-full items-center gap-1.5 text-sm"
                title={t("sidebar.automationHint")}
                aria-expanded={showSessionList && tasksOpen}
                onClick={showTasks}
              >
                <ChevronRightIcon aria-hidden="true" className={cn("size-3.5 shrink-0", showSessionList && tasksOpen && "rotate-90")} />
                <ClockIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">{`${t("sidebar.automationRuns")} (${automationRows.length})`}</span>
              </NavigationItemButton>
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
              <Pane className="session-list-scroll" viewportRef={setViewport} viewportClassName="ps-2 pe-0 pb-1">
                {/* Observe content height as groups expand, collapse or reveal more rows. */}
                <ScrollArea.Content render={<NavigationStack />} style={{ minWidth: 0 }}>
                  {showPending &&
                    pendingGroup !== undefined &&
                    (!listReady || (pendingGroup !== null && !sessions.some((row) => row.cwd === pendingGroup))) && (
                      <div>
                        {pendingGroup !== null && (
                          <div data-sidebar-section="projects" className="px-2 py-1 text-sm font-medium">{projectName(pendingGroup)}</div>
                        )}
                        {pendingRow}
                      </div>
                    )}
                  <SessionListRows rows={displayedSessions}>
                    <SessionList
                      selectedId={selectedId}
                      onSelect={onSelect}
                      viewport={viewport}
                      expansion={expansion}
                      wrapGroupHeader={(cwd, header) => {
                        if (cwd === null) {
                          return (
                            <>
                              {listReady && quickChatHeading !== null && createPortal(
                                <div
                                  onClickCapture={(event) => {
                                    if (viewport === null || viewport.scrollTop <= 1) return
                                    // From a scrolled position the entry returns to the chat rows.
                                    // At the top it keeps its normal disclosure behavior.
                                    event.stopPropagation()
                                    viewport.scrollTop = 0
                                    if (projectOpen.get(QUICK_CHATS_GROUP) !== true) {
                                      setProjectOpen(new Map(projectOpen).set(QUICK_CHATS_GROUP, true))
                                    }
                                  }}
                                >
                                  {header}
                                </div>,
                                quickChatHeading
                              )}
                              {cwd === pendingGroup && pendingRow}
                            </>
                          )
                        }
                        return (
                          <>
                            {cwd === displayedProjects[0]?.[0] && <div data-sidebar-section="projects" />}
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
                        )
                      }}
                      rowActions={(sessionRow) => <SessionRowActions sessionRow={sessionRow} />}
                    />
                  </SessionListRows>
                  {listReady && <SectionOverflow count={projectCount} expanded={allProjectsShown} onChange={setAllProjectsShown} />}
                  {automationRows.length > 0 && (
                    <div data-sidebar-section="automation" data-automation-runs="" className="mt-1">
                      {tasksOpen && <>
                        {displayedTasks.map((row) => renderRow({ ...row, title: automationTitleOf(row.title) ?? row.title }, () => {}))}
                        <SectionOverflow count={automationRows.length} expanded={allTasksShown} onChange={setAllTasksShown} />
                      </>}
                    </div>
                  )}
                </ScrollArea.Content>
              </Pane>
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
