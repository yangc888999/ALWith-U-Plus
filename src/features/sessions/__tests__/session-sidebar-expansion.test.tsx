import { act, cleanup, fireEvent, render, within } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, test, vi } from "vitest"

import { commands } from "@/bindings"
import { type MainScreen, MainSidebarLayout } from "@/features/layout/components/main-sidebar-layout"
import { client } from "@/lib/client"
import { initI18n } from "@/lib/i18n"
import { replaceAutomationSessionRows } from "@/lib/automation-sessions"
import { primeQuickChatRoot } from "@/lib/quick-chat"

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

  const expand = view.getByRole("button", { name: "显示其余 5 条" })
  // The row carries a chevron so it reads as a control, not as plain text.
  expect(expand.querySelector(".lucide-chevron-down")).toBeTruthy()
  expect(expand.querySelector(".rotate-180")).toBeNull()

  fireEvent.click(expand)
  await settle()

  const collapse = view.getByRole("button", { name: "收起" })
  // Virtualization decides how many of the revealed rows actually mount, so only the growth and
  // the presence of a late row are asserted.
  expect(rows()).toBeGreaterThan(3)
  expect(view.getByText("chat 6")).toBeTruthy()
  expect(collapse.querySelector(".rotate-180")).toBeTruthy()

  fireEvent.click(collapse)
  await settle()

  expect(rows()).toBe(3)
  expect(view.getByRole("button", { name: "显示其余 5 条" })).toBeTruthy()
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
  const header = view.getByRole("heading", { name: "定时任务 (1)" })
  expect(view.getByText("提额监控表盘每日更新任务")).toBeTruthy()
  // The markdown heading marker is a prompt artifact, not part of the conversation's name.
  expect(view.queryByText("# 提额监控表盘每日更新任务")).toBeNull()

  const toggle = within(header).getByRole("button")
  fireEvent.click(toggle)
  expect(header).toBeVisible()
  expect(view.queryByText("提额监控表盘每日更新任务")).toBeNull()
  fireEvent.click(toggle)
  expect(view.getByText("提额监控表盘每日更新任务")).toBeVisible()
})

test("each section retains its title when its matching rows are collapsed", async () => {
  const project = { sessionId: "project-chat", title: "Project conversation", cwd: "/tmp/Example Project", updatedAt: null, archived: false }
  const chat = { ...project, sessionId: "quick-chat", title: "Quick conversation", cwd: "/Chat/26-12-02-16-00-00" }
  const task = { ...project, sessionId: "scheduled-chat", title: "Scheduled conversation" }
  client.store.setState({ sessionListLoaded: true, connection: "ready", agent: null, sessionList: [project, chat, task] })
  useSessionsUiStore.setState({ projectOpen: new Map([[project.cwd, true]]) })
  replaceAutomationSessionRows([task])

  const view = render(<Harness />)
  await settle()
  const names = ["聊天 (1)", "项目 (1)", "定时任务 (1)"]
  const sections = names.map((name) => view.getByRole("region", { name }))
  const expectedRows = [chat, project, task]
  for (const [index, section] of sections.entries()) {
    const heading = within(section).getByRole("heading", { name: names[index] })
    const toggle = within(heading).getByRole("button")
    const content = document.getElementById(toggle.getAttribute("aria-controls")!)!
    expect(section.firstElementChild).toContainElement(heading)
    expect(toggle.querySelector("span")?.nextElementSibling).toHaveAttribute("data-sidebar-section-disclosure")
    expect([...content.querySelectorAll("[data-session-id]")].map((row) => row.getAttribute("data-session-id")))
      .toEqual([expectedRows[index].sessionId])
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    expect(heading).toBeVisible()
    expect(content).not.toBeVisible()
    fireEvent.click(toggle)
    expect(content).toBeVisible()
  }
  expect(sections[0].nextElementSibling).toBe(sections[1])
  expect(sections[1].nextElementSibling).toBe(sections[2])
})

test("a restored chat root is regrouped when the native preference finishes loading", async () => {
  const cwd = "/tmp/configured-chat-root"
  const readRoot = vi.spyOn(commands, "quickChatDirectory").mockRejectedValue(new Error("Not loaded"))
  try {
    await primeQuickChatRoot()
    client.store.setState({
      sessionListLoaded: true,
      connection: "ready",
      agent: null,
      sessionList: [{ sessionId: "restored-quick", cwd, title: "Restored quick chat", updatedAt: null, archived: false }]
    })
    const view = render(<Harness />)
    await settle()
    expect(within(view.getByRole("region", { name: "项目 (1)" })).getByRole("button", { name: "configured-chat-root" })).toBeVisible()
    readRoot.mockResolvedValue(cwd)
    await act(primeQuickChatRoot)
    expect(within(view.getByRole("region", { name: "聊天 (1)" })).getByText("Restored quick chat")).toBeVisible()
    expect(view.getByRole("region", { name: "项目 (0)" })).toBeVisible()
  } finally {
    readRoot.mockRejectedValue(new Error("Not loaded"))
    await act(primeQuickChatRoot)
    readRoot.mockRestore()
  }
})

test("projects preview their latest ten and scheduled tasks above five preview their latest three", async () => {
  const projects = Array.from({ length: 12 }, (_, index) => ({
    sessionId: `project-${index}`,
    title: `Conversation ${index}`,
    cwd: `/tmp/Project ${index}`,
    updatedAt: new Date(Date.UTC(2026, 11, index + 1)).toISOString(),
    archived: false
  }))
  client.store.setState({ sessionListLoaded: true, connection: "ready", agent: null, sessionList: projects })
  replaceAutomationSessionRows(projects.slice(0, 6).map((row, index) => ({
    ...row, sessionId: `task-${index}`, title: `Monitor ${index}`
  })))
  const view = render(<Harness />)
  await settle()
  const projectSection = view.getByRole("region", { name: "项目 (12)" })
  const taskSection = view.getByRole("region", { name: "定时任务 (6)" })
  const projectToggle = within(projectSection).getByRole("button", { name: "项目 (12)" })
  fireEvent.click(projectToggle)
  expect(projectToggle).toBeVisible()
  expect(within(projectSection).queryByRole("button", { name: /^Project \d+$/ })).toBeNull()
  fireEvent.click(projectToggle)
  expect(within(projectSection).getAllByRole("button", { name: /^Project \d+$/ }).map((row) => row.getAttribute("aria-label")))
    .toEqual(Array.from({ length: 10 }, (_, index) => `Project ${11 - index}`))
  expect([...taskSection.querySelectorAll("[data-session-id]")].map((row) => row.getAttribute("data-session-id")))
    .toEqual(["task-5", "task-4", "task-3"])
  expect(view.queryByText("Project 1")).toBeNull()
  expect(view.queryByText("Monitor 1")).toBeNull()
  expect(client.state.sessionList).toHaveLength(12)

  fireEvent.click(within(taskSection).getByRole("button", { name: "显示其余 3 条" }))
  expect(view.getByText("Monitor 1")).toBeInTheDocument()
  expect(view.queryByText("Project 1")).toBeNull()
  fireEvent.click(within(projectSection).getByRole("button", { name: "显示其余 2 条" }))
  expect(view.getByText("Project 1")).toBeInTheDocument()
  fireEvent.click(within(projectSection).getByRole("button", { name: "收起" }))
  expect(view.queryByText("Project 1")).toBeNull()
  expect(view.getByText("Monitor 1")).toBeInTheDocument()
  fireEvent.click(within(projectSection).getByRole("button", { name: "显示其余 2 条" }))
  fireEvent.click(projectToggle)
  fireEvent.click(projectToggle)
  expect(within(projectSection).getAllByRole("button", { name: /^Project \d+$/ })).toHaveLength(10)
  expect(within(projectSection).getByRole("button", { name: "显示其余 2 条" })).toBeVisible()
  fireEvent.click(within(taskSection).getByRole("button", { name: "收起" }))
  expect(view.queryByText("Monitor 1")).toBeNull()

  view.rerender(<Harness selectedId="task-0" />)
  expect(view.queryByText("Monitor 0")).toBeNull()
  expect(view.getByText("Monitor 3")).toBeInTheDocument()
})

test("at their thresholds, chats, projects and tasks all show without an overflow control", async () => {
  const rows = (kind: string, count: number) => Array.from({ length: count }, (_, index) => ({
    sessionId: `${kind}-${index}`,
    title: `${kind} ${index}`,
    cwd: kind === "Chat" ? `/tmp/Chat/26-12-12-00-00-0${index}` : `/tmp/${kind} ${index}`,
    updatedAt: null,
    archived: false
  }))
  client.store.setState({ sessionListLoaded: true, connection: "ready", agent: null, sessionList: [...rows("Chat", 3), ...rows("Project", 10)] })
  replaceAutomationSessionRows(rows("Task", 5))
  const view = render(<Harness />)
  await settle()
  expect(within(view.getByRole("region", { name: "聊天 (3)" })).getAllByRole("button", { name: /^Chat \d+$/ })).toHaveLength(3)
  expect(within(view.getByRole("region", { name: "项目 (10)" })).getAllByRole("button", { name: /^Project \d+$/ })).toHaveLength(10)
  expect(within(view.getByRole("region", { name: "定时任务 (5)" })).getAllByRole("button", { name: /^Task \d+$/ })).toHaveLength(5)
  expect(view.queryByRole("button", { name: /显示其余/ })).toBeNull()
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
