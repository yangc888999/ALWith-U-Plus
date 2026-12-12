import { act, cleanup, fireEvent, render, within } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, test } from "vitest"

import { type MainScreen, MainSidebarLayout } from "@/features/layout/components/main-sidebar-layout"
import { client } from "@/lib/client"
import { initI18n } from "@/lib/i18n"
import { replaceAutomationSessionRows } from "@/lib/automation-sessions"

import { SessionSidebar } from "../session-sidebar"
import { useSessionsUiStore } from "../store"

await initI18n("zh-CN")

const originalState = client.state
const originalUi = useSessionsUiStore.getState()
afterEach(async () => {
  await act(async () => {
    cleanup()
    client.store.setState(originalState, true)
    useSessionsUiStore.setState(originalUi, true)
    replaceAutomationSessionRows([])
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
})

function Harness({ selectedId = null }: { selectedId?: string | null }) {
  const [screen, setScreen] = useState<MainScreen>("main")
  return (
    <MainSidebarLayout
      initialPinned
      screen={screen}
      leading={<main />}
      main={<main />}
      sidebar={
        <SessionSidebar
          screen={screen}
          leadingPage="plugins"
          selectedId={selectedId}
          onSelect={() => {}}
          onNewChat={() => {}}
          onNewProjectChat={() => {}}
          onSearch={() => {}}
          onOpenSettings={() => {}}
          onOpenPlugins={() => {}}
          onOpenExtensions={() => {}}
          onOpenAutomation={() => {}}
          onSwitchScreen={() => setScreen(screen === "main" ? "leading" : "main")}
        />
      }
    />
  )
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

test("the chat section expands past its preview and collapses back to it", async () => {
  const cwd = "/Users/leo/Documents/ALwith"
  client.store.setState({
    sessionListLoaded: true,
    connection: "ready",
    agent: null,
    sessionList: Array.from({ length: 8 }, (_, index) => ({
      sessionId: `s-${index}`,
      title: `chat ${index}`,
      cwd,
      updatedAt: `2026-10-0${(index % 9) + 1}T10:00:00Z`,
      archived: false
    }))
  })

  const view = render(<Harness />)
  await settle()

  const rows = () => view.container.querySelectorAll("[data-session-id]").length
  expect(rows()).toBe(3)

  const expand = view.getByRole("button", { name: "展开显示" })
  // The row carries a chevron so it reads as a control, not as plain text.
  expect(expand.querySelector(".lucide-chevron-down")).toBeTruthy()
  expect(expand.querySelector(".rotate-180")).toBeNull()

  fireEvent.click(expand)
  await settle()

  const collapse = view.getByRole("button", { name: "收起显示" })
  // Virtualization decides how many of the revealed rows actually mount, so only the growth and
  // the presence of a late row are asserted.
  expect(rows()).toBeGreaterThan(3)
  expect(view.getByText("chat 6")).toBeTruthy()
  expect(collapse.querySelector(".rotate-180")).toBeTruthy()

  fireEvent.click(collapse)
  await settle()

  expect(rows()).toBe(3)
  expect(view.getByRole("button", { name: "展开显示" })).toBeTruthy()
})

test("scheduled runs live in their own section instead of the project groups", async () => {
  client.store.setState({
    sessionListLoaded: true,
    connection: "ready",
    agent: null,
    sessionList: [
      {
        sessionId: "typed-1",
        title: "帮我看下这笔交易",
        cwd: "/Users/leo/Documents/ALwith",
        updatedAt: "2026-11-04T10:00:00Z",
        archived: false
      }
    ]
  })
  replaceAutomationSessionRows([
    {
      sessionId: "run-1",
      title: "# 提额监控表盘每日更新任务",
      cwd: "/Users/leo/Documents/ALwith",
      updatedAt: "2026-11-04T09:00:00Z",
      archived: false
    }
  ])

  const view = render(<Harness />)
  await settle()

  // Its own section, open to the newest monitors: a scheduled task is a peer of chats/projects,
  // not a folder inside 项目, so the row is visible without a click. The heading is 定时任务 now
  // that one task maps to one persistent monitor conversation instead of daily run rows.
  const header = view.getByRole("button", { name: "定时任务 (1)" })
  expect(view.getByText("提额监控表盘每日更新任务")).toBeTruthy()
  // The markdown heading marker is a prompt artifact, not part of the conversation's name.
  expect(view.queryByText("# 提额监控表盘每日更新任务")).toBeNull()

  // The heading still collapses it.
  fireEvent.click(header)
  await settle()
  expect(view.queryByText("提额监控表盘每日更新任务")).toBeNull()
})

test("projects and scheduled tasks show ten recent entries each and expand independently", async () => {
  const projects = Array.from({ length: 12 }, (_, index) => ({
    sessionId: `project-${index}`,
    title: `Conversation ${index}`,
    cwd: `/tmp/Project ${index}`,
    updatedAt: new Date(Date.UTC(2026, 11, index + 1)).toISOString(),
    archived: false
  }))
  client.store.setState({ sessionListLoaded: true, connection: "ready", agent: null, sessionList: projects })
  replaceAutomationSessionRows(projects.map((row, index) => ({
    ...row, sessionId: `task-${index}`, title: `Monitor ${index}`
  })))
  const view = render(<Harness />)
  await settle()
  const content = view.container.querySelector(".session-list-scroll")!
  const header = view.container.querySelector('[data-slot="sidebar-header"]')!
  expect(header).toContainElement(view.getByRole("button", { name: "项目 (12)" }))
  expect(header).toContainElement(view.getByRole("button", { name: "定时任务 (12)" }))
  expect(content).not.toContainElement(view.getByRole("button", { name: "项目 (12)" }))
  expect(view.getByText("Project 2")).toBeInTheDocument()
  expect(view.getByText("Monitor 2")).toBeInTheDocument()
  expect(view.queryByText("Project 1")).toBeNull()
  expect(view.queryByText("Monitor 1")).toBeNull()
  expect(client.state.sessionList).toHaveLength(12)

  const taskList = view.container.querySelector<HTMLElement>("[data-automation-runs]")!
  fireEvent.click(within(taskList).getByRole("button", { name: "显示其余 2 条" }))
  expect(view.getByText("Monitor 1")).toBeInTheDocument()
  expect(view.queryByText("Project 1")).toBeNull()
  fireEvent.click(view.getByRole("button", { name: "显示其余 2 条" }))
  expect(view.getByText("Project 1")).toBeInTheDocument()
  const collapseProject = view.getAllByRole("button", { name: "收起" }).find((button) => !taskList.contains(button))!
  fireEvent.click(collapseProject)
  expect(view.queryByText("Project 1")).toBeNull()
  expect(view.getByText("Monitor 1")).toBeInTheDocument()
  fireEvent.click(within(taskList).getByRole("button", { name: "收起" }))
  expect(view.queryByText("Monitor 1")).toBeNull()

  view.rerender(<Harness selectedId="task-0" />)
  expect(view.getByText("Monitor 0")).toBeInTheDocument()
  expect(view.queryByText("Monitor 2")).toBeNull()
})

test("scheduled runs declare the sidebar typography surface", async () => {
  client.store.setState({
    sessionListLoaded: true,
    connection: "ready",
    agent: null,
    sessionList: []
  })
  replaceAutomationSessionRows([
    {
      sessionId: "run-typography",
      title: "# Typography monitor",
      cwd: "/Users/leo/Documents/ALwith",
      updatedAt: "2026-11-04T09:00:00Z",
      archived: false
    }
  ])

  const view = render(<Harness />)
  await settle()
  const section = view.container.querySelector("[data-automation-runs]")
  expect(section).not.toBeNull()
  expect(section?.querySelector('[data-slot="navigation-session-item"]')).not.toBeNull()
})
