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

export const FixedChatEntry: Story = {
  globals: { locale: "en" },
  parameters: { a11y: { context: { include: ["[data-sidebar-fixed-chats]", "[data-sidebar-fixed-projects]", "[data-sidebar-fixed-automation]"] } } },
  render: function Render(args) {
    useEffect(() => {
      const { sessionList, sessionListLoaded } = client.state
      const { view, projectOpen, revealed } = useSessionsUiStore.getState()
      const tasks = automationSessionRows()
      client.store.setState({
        sessionListLoaded: true,
        sessionList: Array.from({ length: 24 }, (_, index) => ({
          sessionId: `pinned-story-${index}`,
          cwd: `/tmp/pinned-story-project-${index}`,
          title: `Conversation ${index}`,
          updatedAt: null,
          archived: false
        }))
      })
      replaceAutomationSessionRows(Array.from({ length: 13 }, (_, index) => ({
        sessionId: `pinned-task-${index}`,
        cwd: "/tmp/task-preview",
        title: `Scheduled monitor ${index}`,
        updatedAt: null,
        archived: false
      })))
      useSessionsUiStore.setState({ view: "sessions" })
      return () => {
        client.store.setState({ sessionList, sessionListLoaded })
        replaceAutomationSessionRows(tasks)
        useSessionsUiStore.setState({ view, projectOpen, revealed })
      }
    }, [])
    return (
      <div className="h-[420px]">
        <MainSidebarLayout
          {...args}
          sidebar={
            <SessionSidebar
              screen="main"
              leadingPage="overview"
              selectedId={null}
              onSelect={fn()}
              onNewChat={fixedChatCreate}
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
    const fixed = panel.querySelector<HTMLElement>("[data-sidebar-fixed-chats]")!
    const projects = panel.querySelector<HTMLElement>("[data-sidebar-fixed-projects]")!
    const tasks = panel.querySelector<HTMLElement>("[data-sidebar-fixed-automation]")!
    const viewport = panel.querySelector<HTMLElement>(".session-list-scroll [data-slot='scroll-area-viewport']")!
    const meeting = within(panel).getByRole("button", { name: "Meetings" })
    await waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight))
    const before = fixed.getBoundingClientRect().top
    const projectTop = projects.getBoundingClientRect().top
    const taskTop = tasks.getBoundingClientRect().top
    await expect(viewport.querySelectorAll("[data-automation-runs] [data-session-id]")).toHaveLength(10)
    await expect(within(viewport).getByRole("button", { name: "Show the other 14" })).toBeInTheDocument()
    viewport.scrollTop = viewport.scrollHeight
    await waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0))
    await expect(fixed.getBoundingClientRect().top).toBeCloseTo(before)
    await expect(projects.getBoundingClientRect().top).toBeCloseTo(projectTop)
    await expect(tasks.getBoundingClientRect().top).toBeCloseTo(taskTop)
    await expect(meeting.getBoundingClientRect().bottom).toBeLessThanOrEqual(fixed.getBoundingClientRect().top)
    await userEvent.click(within(fixed).getByRole("button", { name: "Create new chat" }))
    await expect(fixedChatCreate).toHaveBeenCalledTimes(1)
    await expect(viewport.scrollTop).toBeGreaterThan(0)
    await userEvent.click(within(projects).getByRole("button", { name: "Projects (24)" }))
    const visibleTop = viewport.getBoundingClientRect().top
    await waitFor(() => expect(viewport.querySelector('[data-sidebar-section="projects"]')!.getBoundingClientRect().top).toBeCloseTo(visibleTop, 0))
    await userEvent.click(within(tasks).getByRole("button", { name: "Scheduled tasks (13)" }))
    await waitFor(() => expect(viewport.querySelector('[data-sidebar-section="automation"]')!.getBoundingClientRect().top).toBeCloseTo(visibleTop, 0))
    await userEvent.click(within(fixed).getByRole("button", { name: /^Chats/ }))
    await waitFor(() => expect(viewport.scrollTop).toBe(0))
    await userEvent.click(meeting)
    await expect(within(fixed).getByRole("button", { name: "Chats" })).toBeVisible()
    await userEvent.click(within(fixed).getByRole("button", { name: "Chats" }))
    await waitFor(() => expect(panel.querySelector(".session-list-scroll")).not.toBeNull())
  }
}
