import type { ExtensionManifest } from "@alwith/module-extension"
import type { HostSnapshot } from "@alwith/module-extension/host"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { useContext, useEffect, useState } from "react"
import { expect, fn, waitFor, within } from "storybook/test"

import { SidebarInset } from "../../src/components/ui/sidebar"
import { ExtensionNavigation } from "../../src/features/extensions/extension-navigation"
import { LeadingNavigation } from "../../src/features/layout/components/leading-navigation"
import { MainSidebarLayout } from "../../src/features/layout/components/main-sidebar-layout"
import { CanvasContext } from "../../src/features/layout/lib/canvas-context"
import { SessionSidebar } from "../../src/features/sessions/session-sidebar"
import { useSessionsUiStore } from "../../src/features/sessions/store"
import { automationSessionRows, replaceAutomationSessionRows } from "../../src/lib/automation-sessions"
import { client } from "../../src/lib/client"
import { isMac } from "../../src/lib/platform"

const meta = {
  title: "Layout/Direction",
  component: MainSidebarLayout,
  args: {
    initialPinned: true,
    screen: "main",
    sidebar: (
      <div className="p-8" data-testid="navigation">
        Navigation
      </div>
    ),
    main: <div className="p-8">Chat</div>,
    leading: <div className="p-8">Activity</div>
  }
} satisfies Meta<typeof MainSidebarLayout>
export default meta
type Story = StoryObj<typeof meta>

const extensionManifests: ExtensionManifest[] = Array.from({ length: 20 }, (_, index) => ({
  id: `app-${index}`,
  name: `App ${index + 1}`,
  version: "1.0.0",
  manifestVersion: 3,
  entry: "main.js",
  dataSchemaVersion: 1,
  dependencies: { "@alwith/module-extension": "^0.1.0" },
  hosts: {}
}))
const extensionHost: HostSnapshot = {
  instances: [],
  commands: [],
  views: extensionManifests.map((item) => ({
    id: `${item.id}/page`,
    extensionId: item.id,
    title: item.name,
    kind: "surfaces",
    mount: () => () => {}
  })),
  actions: extensionManifests.map((item, index) => ({
    id: `${item.id}/open`,
    extensionId: item.id,
    title: item.name,
    placement: "navigation",
    icon: index % 2 === 0 ? "chart" : "globe",
    target: { type: "surface", id: `${item.id}/page` }
  }))
}

export const LeadingApps: Story = {
  args: { screen: "leading" },
  globals: { locale: "en" },
  render: function Render(args) {
    const [active, setActive] = useState<string | null>(null)
    return (
      <div className="h-[640px] bg-sidebar">
        <MainSidebarLayout
          {...args}
          leading={
            <>
              <LeadingNavigation
                activePage={active ? null : "extensions"}
                onOpenOverview={() => setActive(null)}
                onOpenSkills={() => setActive(null)}
                onOpenUsage={() => setActive(null)}
                onOpenPlugins={() => setActive(null)}
                onOpenArchives={() => setActive(null)}
                onOpenExtensions={() => setActive(null)}
                onOpenAutomation={() => setActive(null)}
                onOpenGroups={() => setActive(null)}
              >
                <ExtensionNavigation
                  host={extensionHost}
                  manifests={extensionManifests}
                  activeView={active}
                  onOpenSurface={setActive}
                  onError={(error) => {
                    throw error
                  }}
                />
              </LeadingNavigation>
              <SidebarInset className="main-chat-surface flex min-h-0 flex-col p-8">
                <h1>{active ?? "Extensions"}</h1>
              </SidebarInset>
            </>
          }
        />
      </div>
    )
  },
  play: async ({ canvas, userEvent }) => {
    const fixed = await canvas.findByRole("button", { name: "Extensions" })
    const top = fixed.getBoundingClientRect().top
    const list = canvas.getByRole("region", { name: "Extension navigation" })
    await expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
    list.scrollTop = list.scrollHeight
    await userEvent.click(canvas.getByRole("button", { name: "App 20" }))
    await expect(canvas.getByRole("heading")).toHaveTextContent("app-19/page")
    await expect(fixed.getBoundingClientRect().top).toBe(top)
    await expect(canvas.getByRole("button", { name: "App 20" })).toHaveAttribute("aria-current", "page")
    await expect(fixed).not.toHaveAttribute("aria-current")
  }
}

export const LeadingFeatures: Story = {
  args: { screen: "leading" },
  globals: { locale: "zh-CN" },
  render: function Render(args) {
    const [page, setPage] = useState<"overview" | "plugins" | "extensions" | "archives" | "automation" | "groups" | "skills" | "usage">(
      "overview"
    )
    return (
      <div className="h-[640px] bg-sidebar">
        <MainSidebarLayout
          {...args}
          leading={
            <>
              <LeadingNavigation
                activePage={page}
                onOpenOverview={() => setPage("overview")}
                onOpenSkills={() => setPage("skills")}
                onOpenUsage={() => setPage("usage")}
                onOpenPlugins={() => setPage("plugins")}
                onOpenExtensions={() => setPage("extensions")}
                onOpenArchives={() => setPage("archives")}
                onOpenAutomation={() => setPage("automation")}
                onOpenGroups={() => setPage("groups")}
              />
              <SidebarInset className="main-chat-surface p-8">
                <h1>{page}</h1>
              </SidebarInset>
            </>
          }
        />
      </div>
    )
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "插件" }))
    await expect(canvas.getByRole("heading")).toHaveTextContent("plugins")
    await expect(canvas.getByRole("button", { name: "插件" })).toHaveAttribute("aria-current", "page")
    await userEvent.click(canvas.getByRole("button", { name: "会议" }))
    await expect(canvas.getByRole("heading")).toHaveTextContent("groups")
    await userEvent.click(canvas.getByRole("button", { name: "定时任务" }))
    await expect(canvas.getByRole("heading")).toHaveTextContent("automation")
  }
}

export const English: Story = {
  globals: { locale: "en" },
  play: async ({ canvasElement }) => {
    await waitFor(() => {
      const sidebar = canvasElement.querySelector(".main-sidebar-panel")!
      const main = canvasElement.querySelector('[data-screen-panel="main"]')!
      void expect(sidebar.getBoundingClientRect().right).toBeCloseTo(main.getBoundingClientRect().left, 0)
      void expect(getComputedStyle(main).direction).toBe("ltr")
    })
  }
}

export const Arabic: Story = {
  globals: { locale: "ar" },
  play: async ({ canvasElement }) => {
    await waitFor(() => {
      const sidebar = canvasElement.querySelector(".main-sidebar-panel")!
      const main = canvasElement.querySelector('[data-screen-panel="main"]')!
      const viewport = canvasElement.querySelector('[data-slot="sidebar-wrapper"]')!
      void expect(getComputedStyle(main).direction).toBe("rtl")
      void expect(sidebar.getBoundingClientRect().left).toBeCloseTo(main.getBoundingClientRect().right, 0)
      void expect(sidebar.getBoundingClientRect().right).toBeCloseTo(viewport.getBoundingClientRect().right - 4, 0)
      void expect(main.getBoundingClientRect().left).toBeCloseTo(viewport.getBoundingClientRect().left + 4, 0)
    })
  }
}

export const ArabicActivity: Story = {
  args: { screen: "leading" },
  globals: { locale: "ar" },
  play: async ({ canvasElement }) => {
    await waitFor(() => {
      const sidebar = canvasElement.querySelector(".main-sidebar-panel")!
      const leading = canvasElement.querySelector('[data-screen-panel="leading"]')!
      void expect(sidebar.getBoundingClientRect().right).toBeCloseTo(leading.getBoundingClientRect().left, 0)
      void expect(getComputedStyle(leading).direction).toBe("rtl")
    })
  }
}

/** Observe every resize frame: settled-only checks miss width-transition drift. */
export const ContinuousResize: Story = {
  globals: { locale: "en" },
  render: (args) => (
    <div data-resize-host style={{ width: 1000, height: 600 }}>
      <MainSidebarLayout
        {...args}
        main={
          <div className="mx-auto w-full max-w-xl" data-centered-chat>
            Chat
          </div>
        }
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const host = canvasElement.querySelector<HTMLElement>("[data-resize-host]")!
    const sidebar = canvasElement.querySelector<HTMLElement>(".main-sidebar-panel")!
    const main = canvasElement.querySelector<HTMLElement>('[data-screen-panel="main"]')!
    const chat = canvasElement.querySelector<HTMLElement>("[data-centered-chat]")!
    for (const width of [980, 940, 900, 850, 800, 850, 920, 1000]) {
      host.style.width = `${width}px`
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      await waitFor(async () => {
      const panel = main.getBoundingClientRect()
      const content = chat.getBoundingClientRect()
      await expect(panel.left).toBeCloseTo(sidebar.getBoundingClientRect().right, 0)
      await expect(panel.right).toBeCloseTo(host.getBoundingClientRect().right - 4, 0)
      await expect((content.left + content.right) / 2).toBeCloseTo((panel.left + panel.right) / 2, 0)
      })
    }
  }
}

export const EnglishFloatingSidebar: Story = {
  args: { initialPinned: false },
  globals: { locale: "en" },
  play: async ({ canvasElement, canvas, userEvent }) => {
    const host = canvasElement.querySelector<HTMLElement>("[data-sidebar-mode]")!
    const toggle = canvas.getByRole("switch")
    await userEvent.hover(toggle)
    await expect(host).toHaveAttribute("data-rail-show")
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    await userEvent.click(toggle)
    await waitFor(() => expect(host).toHaveAttribute("data-sidebar-mode", "pinned"))
    await expect(toggle).toHaveAttribute("aria-expanded", "true")
    await userEvent.click(toggle)
    await waitFor(() => expect(host).toHaveAttribute("data-sidebar-mode", "hidden"))
  }
}

export const ArabicFloatingSidebar: Story = { ...EnglishFloatingSidebar, globals: { locale: "ar" } }

const newRailTask = fn()

function RailTestConversation() {
  const canvas = useContext(CanvasContext)
  return <main className="main-chat-surface p-6" data-canvas-budget={canvas?.budget}>Conversation</main>
}

export const CollapsedNavigationRail: Story = {
  globals: { locale: "en", theme: "dark" },
  render: function Render(args) {
    return (
      <div className="h-[550px]" data-rail-test-window>
        <MainSidebarLayout
          {...args}
          initialPinned={false}
          sidebar={
            <SessionSidebar
              screen="main"
              leadingPage="overview"
              selectedId={null}
              onSelect={fn()}
              onNewChat={newRailTask}
              onNewProjectChat={fn()}
              onSearch={fn()}
              onOpenSettings={fn()}
              onOpenPlugins={fn()}
              onOpenExtensions={fn()}
              onOpenAutomation={fn()}
              onSwitchScreen={fn()}
            />
          }
          main={<RailTestConversation />}
        />
      </div>
    )
  },
  play: async ({ canvasElement, canvas, userEvent }) => {
    const rail = await canvas.findByRole("navigation", { name: "Feature navigation" })
    const railActions = within(rail)
    const frame = canvasElement.querySelector<HTMLElement>("[data-rail-test-window]")!
    const panel = canvasElement.querySelector<HTMLElement>("[data-sidebar-mode]")!
    const content = canvas.getByText("Conversation")
    const sidebar = canvasElement.querySelector<HTMLElement>(".main-sidebar-rail")!
    const viewport = canvasElement.querySelector<HTMLElement>(".main-canvas-viewport")!
    const width = isMac() ? 80 : 48
    const expand = railActions.getByRole("button", { name: "Pin sidebar" })
    await expect(expand.querySelector("svg")).toHaveClass("lucide-chevron-right")
    const assertRailAlignment = async (railWidth: number): Promise<void> => {
      const railBox = sidebar.getBoundingClientRect()
      const buttonBox = expand.getBoundingClientRect()
      await expect(railBox.width).toBeCloseTo(railWidth, 0)
      await expect(content.getBoundingClientRect().left).toBeCloseTo(railBox.right, 0)
      await expect((buttonBox.left + buttonBox.right) / 2).toBeCloseTo((railBox.left + railBox.right) / 2, 0)
      await expect(buttonBox.width).toBeCloseTo(34, 0)
      for (const glyph of rail.querySelectorAll("[data-rail-action] > svg")) {
        await expect(glyph.getBoundingClientRect().width).toBeCloseTo(22, 0)
        await expect(glyph.getBoundingClientRect().height).toBeCloseTo(22, 0)
      }
      await expect(rail.querySelector('[data-slot="avatar"]')?.getBoundingClientRect().width).toBeCloseTo(26, 0)
      await expect(Number(content.dataset.canvasBudget)).toBeCloseTo(viewport.clientWidth - railWidth, 0)
    }
    await waitFor(() => assertRailAlignment(width))
    if (isMac()) {
      // A 125% webview zoom gives each native titlebar point 0.8 CSS pixels.
      frame.style.setProperty("--window-zoom-correction", "0.8")
      try {
        await waitFor(() => assertRailAlignment(64))
      } finally {
        frame.style.removeProperty("--window-zoom-correction")
      }
      await waitFor(() => assertRailAlignment(80))
    }
    await userEvent.click(railActions.getByRole("button", { name: "New task" }))
    await expect(newRailTask).toHaveBeenCalled()

    frame.style.height = "280px"
    const scroll = rail.querySelector<HTMLElement>(".sidebar-rail-scroll")!
    const settings = railActions.getByRole("button", { name: "Settings" })
    await waitFor(() => expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight))
    scroll.scrollTop = scroll.scrollHeight
    await expect(settings.getBoundingClientRect().bottom).toBeLessThan(frame.getBoundingClientRect().bottom)
    await expect(railActions.getByRole("button", { name: "Projects" }).getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(scroll.getBoundingClientRect().bottom + 1)

    await userEvent.click(expand)
    await waitFor(() => expect(panel).toHaveAttribute("data-sidebar-mode", "pinned"))
    frame.style.removeProperty("height")
    const expandedSidebar = canvasElement.querySelector<HTMLElement>(".main-sidebar-panel")!
    await userEvent.click(await within(expandedSidebar).findByRole("switch", { name: "Collapse sidebar" }))
    await waitFor(() => expect(panel).toHaveAttribute("data-sidebar-mode", "hidden"))
  }
}

export const CollapsedNavigationRailLight: Story = {
  ...CollapsedNavigationRail,
  globals: { locale: "en", theme: "light" }
}

const fixedChatCreate = fn()
const sidebarDemoLabels = {
  chats: ["对比项目差距与移植工作量", "三星 PM 991 固态使用体验", "排查电脑空间不足", "整理本周待办"],
  projects: [
    "交易北极星指标", "用户交易及在贷分析", "提额监控表盘", "商户复购分析", "风险策略复盘", "亲情卡体验分析",
    "交易漏斗优化", "分期转化跟踪", "月度运营复盘", "客户留存分析", "活动回访", "指标字典维护"
  ],
  tasks: ["每日交易指标监控", "项目进度周报", "模型目录更新", "用量统计汇总"]
}

export const FixedChatEntry: Story = {
  globals: { locale: "en" },
  parameters: { a11y: { context: {
    include: [".sidebar-session-sections"],
    // The project hover trigger is shared with the existing project menu stories.
    exclude: ['[data-sidebar-section="projects"] [data-slot="popover-trigger"][role="presentation"]']
  } } },
  render: function Render(args, { parameters }) {
    const demo = parameters.sidebarDemo === true
    useEffect(() => {
      const { sessionList, sessionListLoaded } = client.state
      const { view, projectOpen, revealed } = useSessionsUiStore.getState()
      const tasks = automationSessionRows()
      client.store.setState({
        sessionListLoaded: true,
        sessionList: [
          ...Array.from({ length: 24 }, (_, index) => ({
            sessionId: `pinned-story-${index}`,
            cwd: `/tmp/${demo ? sidebarDemoLabels.projects[index] ?? `项目 ${index + 1}` : `pinned-story-project-${index}`}`,
            title: demo ? `项目会话 ${index + 1}` : `Project conversation ${index}`,
            updatedAt: null,
            archived: false
          })),
          ...Array.from({ length: 4 }, (_, index) => ({
            sessionId: `pinned-chat-${index}`,
            cwd: `/tmp/Chat/26-12-12-10-00-0${index}`,
            title: demo ? sidebarDemoLabels.chats[index] : `Quick conversation ${index}`,
            updatedAt: null,
            archived: false
          }))
        ]
      })
      replaceAutomationSessionRows(Array.from({ length: 13 }, (_, index) => ({
        sessionId: `pinned-task-${index}`,
        cwd: "/tmp/task-preview",
        title: demo ? sidebarDemoLabels.tasks[index] ?? `定时监控 ${index + 1}` : `Scheduled monitor ${index}`,
        updatedAt: null,
        archived: false
      })))
      useSessionsUiStore.setState({
        view: "sessions",
        projectOpen: demo ? new Map() : new Map([["/tmp/pinned-story-project-0", true]]),
        revealed: new Map()
      })
      return () => {
        client.store.setState({ sessionList, sessionListLoaded })
        replaceAutomationSessionRows(tasks)
        useSessionsUiStore.setState({ view, projectOpen, revealed })
      }
    }, [demo])
    return (
      <div className={demo ? "h-dvh min-h-[640px]" : "h-[820px]"}>
        <MainSidebarLayout
          {...args}
          sidebar={
            <SessionSidebar
              screen="main"
              leadingPage="overview"
              selectedId={null}
              onSelect={fn()}
              onNewChat={fixedChatCreate}
              onNewProject={demo ? fn() : undefined}
              onNewProjectChat={fn()}
              onSearch={fn()}
              onOpenSettings={fn()}
              onOpenPlugins={fn()}
              onOpenExtensions={fn()}
              onOpenAutomation={fn()}
              onSwitchScreen={fn()}
            />
          }
        />
      </div>
    )
  },
  play: async ({ canvasElement, userEvent }) => {
    const panel = canvasElement.querySelector<HTMLElement>(".main-sidebar-panel")!
    const sidebar = within(panel)
    const chats = await sidebar.findByRole("region", { name: "Chats (4)" })
    const projects = await sidebar.findByRole("region", { name: "Projects (24)" })
    const tasks = await sidebar.findByRole("region", { name: "Scheduled tasks (13)" })
    const sections = [chats, projects, tasks]
    const headings = sections.map((section) => section.querySelector<HTMLElement>("[data-sidebar-section-heading]")!)
    const panes = sections.map((section) => section.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!)
    const [chatPane, projectPane, taskPane] = panes
    const meeting = within(panel).getByRole("button", { name: "Meetings" })
    const navigationIconLeft = meeting.querySelector("svg")!.getBoundingClientRect().left
    const folder = within(projects).getByText("pinned-story-project-0")
    const projectChat = await within(projects).findByText("Project conversation 0")
    await expect(getComputedStyle(folder).fontSize).toBe("13px")
    await expect(projectChat.getBoundingClientRect().left).toBeGreaterThan(folder.getBoundingClientRect().left)
    for (const heading of headings) {
      const label = heading.querySelector("button > span")!
      await expect(getComputedStyle(label).fontSize).toBe(getComputedStyle(folder).fontSize)
      const icon = heading.querySelector("svg")!
      const chevron = heading.querySelector("[data-sidebar-section-disclosure]")!
      await expect(icon.getBoundingClientRect().left).toBeCloseTo(navigationIconLeft)
      await expect(chevron.getBoundingClientRect().left).toBeGreaterThanOrEqual(label.getBoundingClientRect().right)
    }
    for (const [pane, label] of [
      [chatPane, await within(chats).findByText("Quick conversation 0")],
      [projectPane, projectChat],
      [taskPane, await within(tasks).findByText("Scheduled monitor 0")]
    ] as const) {
      await expect(pane).toContainElement(label)
      await expect(pane.clientHeight).toBeGreaterThan(0)
      await expect(getComputedStyle(label).fontSize).toBe(getComputedStyle(folder).fontSize)
      await expect(getComputedStyle(label).lineHeight).toBe(getComputedStyle(folder).lineHeight)
    }
    await expect(chatPane.getBoundingClientRect().bottom).toBeLessThanOrEqual(headings[1].getBoundingClientRect().top)
    await expect(projectPane.getBoundingClientRect().bottom).toBeLessThanOrEqual(headings[2].getBoundingClientRect().top)
    await expect(chatPane.querySelectorAll("[data-session-id]")).toHaveLength(3)
    await expect(taskPane.querySelectorAll("[data-session-id]")).toHaveLength(3)
    const projectToggle = within(projects).getByRole("button", { name: "Projects (24)" })
    const projectFolders = within(projects).queryAllByRole
    await expect(projectFolders("button", { name: /^pinned-story-project-/ })).toHaveLength(10)
    await userEvent.click(projectToggle)
    await expect(projectToggle).toBeVisible()
    await expect(projectFolders("button", { name: /^pinned-story-project-/ })).toHaveLength(0)
    await userEvent.click(projectToggle)
    await expect(projectFolders("button", { name: /^pinned-story-project-/ })).toHaveLength(10)
    const reopenedProjectPane = projects.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!
    const previewHeights = panes.map((pane, index) => (index === 1 ? reopenedProjectPane : pane).clientHeight)
    const previewTops = headings.map((heading) => heading.getBoundingClientRect().top)
    await expect(chatPane.clientHeight).toBe(chatPane.scrollHeight)
    await expect(taskPane.clientHeight).toBe(taskPane.scrollHeight)
    await userEvent.click(within(projects).getByRole("button", { name: "Show the other 14" }))
    await expect(projectFolders("button", { name: /^pinned-story-project-/ })).toHaveLength(24)
    await expect([chatPane.clientHeight, reopenedProjectPane.clientHeight, taskPane.clientHeight]).toEqual(previewHeights)
    await expect(headings.map((heading) => heading.getBoundingClientRect().top)).toEqual(previewTops)
    await expect(reopenedProjectPane.scrollTop).toBeGreaterThan(0)
    await waitFor(() => expect(reopenedProjectPane.scrollHeight).toBeGreaterThan(reopenedProjectPane.clientHeight))
    const before = headings.map((heading) => heading.getBoundingClientRect().top)
    reopenedProjectPane.scrollTop = reopenedProjectPane.scrollHeight
    await waitFor(() => expect(reopenedProjectPane.scrollTop).toBeGreaterThan(0))
    await expect(taskPane.scrollTop).toBe(0)
    for (const [index, heading] of headings.entries()) {
      await expect(heading.getBoundingClientRect().top).toBeCloseTo(before[index])
    }
    await userEvent.click(within(tasks).getByRole("button", { name: "Show the other 10" }))
    const taskTop = headings[2].getBoundingClientRect().top
    taskPane.scrollTop = taskPane.scrollHeight
    await waitFor(() => expect(taskPane.scrollTop).toBeGreaterThan(0))
    await expect(headings[2].getBoundingClientRect().top).toBeCloseTo(taskTop)
    const taskToggle = within(tasks).getByRole("button", { name: "Scheduled tasks (13)" })
    await userEvent.click(taskToggle)
    await expect(taskToggle).toHaveAttribute("aria-expanded", "false")
    await expect(taskToggle).toBeVisible()
    await expect(within(tasks).queryByText("Scheduled monitor 0")).toBeNull()
    await userEvent.click(taskToggle)
    await expect(await within(tasks).findByText("Scheduled monitor 0")).toBeVisible()
    await expect(meeting.getBoundingClientRect().bottom).toBeLessThanOrEqual(before[0])
    await userEvent.click(within(chats).getByRole("button", { name: "Create new chat" }))
    await expect(fixedChatCreate).toHaveBeenCalledTimes(1)
    await userEvent.click(meeting)
    await userEvent.click(sidebar.getByRole("button", { name: "Chats" }))
    await expect(sidebar.getByRole("region", { name: "Chats (4)" })).toBeVisible()
  }
}

export const FixedChatEntryDark: Story = {
  ...FixedChatEntry,
  globals: { locale: "zh-CN", theme: "dark" },
  play: async ({ canvasElement }) => {
    const { findByRole } = within(canvasElement)
    const chats = await findByRole("region", { name: "聊天 (4)" })
    const projects = await findByRole("region", { name: "项目 (24)" })
    const tasks = await findByRole("region", { name: "定时任务 (13)" })
    const labels = [
      within(chats).getByText("Quick conversation 0"),
      within(projects).getByText("Project conversation 0"),
      within(projects).getByText("pinned-story-project-0"),
      within(tasks).getByText("Scheduled monitor 0")
    ]
    for (const label of labels) {
      await expect(getComputedStyle(label).fontSize).toBe("13px")
      await expect(getComputedStyle(label).lineHeight).toBe("18px")
    }
  }
}

export const SidebarDemo: Story = {
  ...FixedChatEntryDark,
  name: "会话侧栏 Demo",
  parameters: { ...FixedChatEntryDark.parameters, layout: "fullscreen", sidebarDemo: true },
  args: {
    chatMode: true,
    main: (
      <main className="space-y-3 px-8 py-12 text-sm">
        <h1 className="text-lg font-semibold">会话侧栏 · 交互 Demo</h1>
        <p>一级展开：点击「项目」标题，始终先显示最近 10 个项目。</p>
        <p>二级展开：点击「显示其余 14 条」，再查看第 11–24 个项目。</p>
        <p>试着收起整个项目区再打开：它会回到 10 个，聊天和定时任务保持各自的列表。</p>
      </main>
    )
  },
  play: undefined
}
