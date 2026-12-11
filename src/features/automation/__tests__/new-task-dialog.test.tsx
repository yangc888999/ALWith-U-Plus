import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import i18n from "i18next"
import { beforeAll, beforeEach, expect, test, vi } from "vitest"

import { initI18n } from "@/lib/i18n"

const { openFolder, larkApi } = vi.hoisted(() => ({
  openFolder: vi.fn(),
  larkApi: { status: vi.fn(), auth: vi.fn(), targets: vi.fn(), login: vi.fn(), complete: vi.fn(), writePrompt: vi.fn() }
}))

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isTauri: () => true
}))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openFolder }))
// The dialog only needs the catalog shape, not the settings bridge's IPC subscriptions.
vi.mock("@/lib/settings-bridge", () => ({ useSettingsNativeModels: () => undefined }))
vi.mock("@/lib/use-providers", () => ({ useProviders: () => null }))
// The dialog reads the default folder, the Lark CLI status and the Lark sign-in on open, and the
// target picker probes chats once it is expanded. Keeping those pending by default avoids React
// state updates outside act() while leaving the settled dialog (what these tests assert) unchanged;
// the Lark tests below resolve them explicitly.
vi.mock("@/bindings", () => ({
  commands: new Proxy({} as Record<string, unknown>, {
    get: (_target, key) => {
      if (key === "larkCliStatus") return () => larkApi.status()
      if (key === "larkCliAuthStatus") return () => larkApi.auth()
      if (key === "larkCliAuthLogin") return (args: unknown) => larkApi.login(args)
      if (key === "larkCliAuthComplete") return (args: unknown) => larkApi.complete(args)
      if (key === "larkCliTargets") return () => larkApi.targets()
      if (key === "readTextFile")
        return (args: { path: string }) => Promise.resolve(`# Prompt\n\nRead from ${args.path}`)
      if (key === "automationPromptWrite") return (args: unknown) => larkApi.writePrompt(args)
      return () => new Promise(() => {})
    }
  })
}))
// 与 ① ② ③ ④ 同一个出口：弹窗只消费 `useModelOptions()` 的分组与候选，不再自带第二份目录。
// 这里的 label 是出口清洗后的结果（不带星号别名 / 「可能不可用」）。
vi.mock("@/lib/use-model-options", () => ({
  useModelOptions: () => {
    const sol = {
      id: "gpt-6.1-sol",
      label: "GPT 6.1 Sol",
      shortLabel: null,
      groupId: "chatgpt",
      groupName: "ChatGPT",
      enabled: true,
      available: true,
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      effortSupported: true,
      fastCapable: true,
      fastMode: false,
      contextWindow: null,
      icon: "chatgpt",
      order: 0,
      selected: false,
      isNative: true
    }
    const qwen = {
      id: "gateway:qwen:qwen-flash",
      label: "Qwen Flash",
      shortLabel: null,
      groupId: "qwen",
      groupName: "Qwen",
      enabled: true,
      available: true,
      efforts: [],
      defaultEffort: null,
      effortSupported: false,
      fastCapable: false,
      fastMode: false,
      contextWindow: null,
      icon: "provider:qwen",
      order: 1,
      selected: false,
      isNative: false
    }
    const retired = {
      id: "gpt-6.1-terra",
      label: "6.1 Terra",
      shortLabel: null,
      groupId: "chatgpt",
      groupName: "ChatGPT",
      enabled: true,
      available: false,
      efforts: ["low", "medium"],
      defaultEffort: "medium",
      effortSupported: true,
      fastCapable: true,
      fastMode: false,
      contextWindow: null,
      icon: "chatgpt",
      order: 1,
      selected: false,
      isNative: true
    }
    const options = [sol, retired, qwen]
    return {
      status: "ready",
      shortlistConfigured: true,
      groups: [
        { id: "chatgpt", name: "ChatGPT", icon: "chatgpt", order: 0, options: [sol, retired] },
        { id: "qwen", name: "Qwen", icon: "provider:qwen", order: 1, options: [qwen] }
      ],
      options,
      byId: (id: string) => options.find((option) => option.id === id) ?? null,
      effortFor: (id: string) => options.find((option) => option.id === id)?.efforts ?? [],
      fastModeFor: () => false,
      isFastCapable: (id: string) => options.find((option) => option.id === id)?.fastCapable ?? false,
      signature: "test-model-options"
    }
  }
}))

import { DEFAULT_TASK_DRAFT, NewTaskDialog } from "../new-task-dialog"
import type { ScheduledTask } from "../types"

beforeAll(async () => {
  await initI18n("en")
})

beforeEach(() => {
  openFolder.mockReset()
  openFolder.mockImplementation((options: { directory?: boolean }) =>
    Promise.resolve(options.directory ? "/tmp/project" : "/tmp/project/prompt.md")
  )
  // 默认全部挂起：没有授权人本人、没有 CLI 状态，弹窗停在「推送关着」的初始态。
  larkApi.status.mockReset().mockImplementation(() => new Promise(() => {}))
  larkApi.auth.mockReset().mockImplementation(() => new Promise(() => {}))
  larkApi.targets.mockReset().mockImplementation(() => new Promise(() => {}))
  larkApi.login.mockReset().mockImplementation(() => new Promise(() => {}))
  larkApi.writePrompt.mockReset().mockResolvedValue(null)
  larkApi.complete.mockReset().mockImplementation(() => new Promise(() => {}))
})

const CLI_READY = { available: true, cliPath: "/usr/local/bin/lark-cli", version: "1.0.0", hint: "" }
const SIGNED_IN = {
  loggedIn: true,
  brand: "feishu",
  appId: "cli_a1",
  defaultIdentity: "auto",
  identities: [
    {
      kind: "user",
      available: true,
      status: "ready",
      userName: "测试同学",
      openId: "ou_self",
      tokenStatus: "valid",
      scopes: []
    },
    {
      kind: "bot",
      available: true,
      status: "ready",
      userName: null,
      openId: null,
      tokenStatus: null,
      scopes: []
    }
  ]
}

function renderDialog(onSubmit = vi.fn(), task: ScheduledTask | null = null, executed = false) {
  const onOpenChange = vi.fn()
  const view = render(
    <NewTaskDialog open onOpenChange={onOpenChange} task={task} executed={executed} onSubmit={onSubmit} />
  )
  return { view, onSubmit, onOpenChange }
}

async function fillRequiredFields(): Promise<void> {
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "交易日切片更新" } })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Choose project folder" }))
  })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Choose MD file" }))
  })
}

test("project folder and prompt file are picked through dialogs, not typed in", async () => {
  const { onSubmit } = renderDialog()
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "交易日切片更新" } })
  openFolder.mockResolvedValueOnce("/Users/flyme/Documents/YUP/部门")
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Choose project folder" }))
  })
  openFolder.mockResolvedValueOnce("/Users/flyme/Documents/YUP/部门/daily.md")
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Choose MD file" }))
  })

  expect(openFolder).toHaveBeenCalledWith(expect.objectContaining({ directory: true, multiple: false }))
  expect(screen.getByText("/Users/flyme/Documents/YUP/部门")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Choose MD file" }).textContent).toContain("daily.md")

  // A task can pin the model it runs on; the options come from the shared model catalog.
  fireEvent.change(screen.getByLabelText("Model"), {
    target: { value: "gateway:qwen:qwen-flash" }
  })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })

  expect(onSubmit).toHaveBeenCalledOnce()
  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
    cwd: "/Users/flyme/Documents/YUP/部门",
    promptFile: "/Users/flyme/Documents/YUP/部门/daily.md",
    model: "gateway:qwen:qwen-flash"
  })
})

test("a template file and editable task instructions are saved together", async () => {
  const { onSubmit } = renderDialog()
  await fillRequiredFields()
  const instruction = screen.getByLabelText(i18n.t("automation.fieldInstruction"))
  fireEvent.change(instruction, { target: { value: "  Report yesterday's GMV and include the final chart.  " } })
  openFolder.mockResolvedValueOnce("/tmp/project/revised-template.md")
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Choose MD file" }))
  })

  expect(instruction).toHaveValue("  Report yesterday's GMV and include the final chart.  ")
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(onSubmit).toHaveBeenCalledOnce()
  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
    promptFile: "/tmp/project/revised-template.md",
    instruction: "Report yesterday's GMV and include the final chart."
  })
})

test("editing the prompt preview auto-saves the selected Markdown file", async () => {
  const task: ScheduledTask = {
    ...DEFAULT_TASK_DRAFT,
    id: "editable-prompt",
    name: "Editable prompt",
    cwd: "/tmp/project",
    promptFile: "/tmp/project/template.md",
    larkNotify: false,
    nextRunAt: null,
    monitorSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
  renderDialog(vi.fn(), task)
  const editor = screen.getByLabelText(i18n.t("automation.fieldPromptFile"))
  await waitFor(() => expect(editor).toHaveValue("# Prompt\n\nRead from /tmp/project/template.md"))
  expect(editor).not.toHaveAttribute("readonly")
  fireEvent.change(editor, { target: { value: "# Revised prompt\n" } })
  await waitFor(() =>
    expect(larkApi.writePrompt).toHaveBeenCalledWith({
      cwd: "/tmp/project",
      path: "/tmp/project/template.md",
      content: "# Revised prompt\n"
    })
  )
  expect(screen.getByText(i18n.t("automation.promptFileSaved"))).toBeTruthy()
})

test("submitting flushes a pending prompt edit before closing", async () => {
  const task: ScheduledTask = {
    ...DEFAULT_TASK_DRAFT,
    id: "flush-prompt",
    name: "Flush prompt",
    cwd: "/tmp/project",
    promptFile: "/tmp/project/template.md",
    larkNotify: false,
    nextRunAt: null,
    monitorSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
  const { onSubmit } = renderDialog(vi.fn(), task)
  const editor = screen.getByLabelText(i18n.t("automation.fieldPromptFile"))
  await waitFor(() => expect(editor).toHaveValue("# Prompt\n\nRead from /tmp/project/template.md"))
  fireEvent.change(editor, { target: { value: "# Flush before close\n" } })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(larkApi.writePrompt).toHaveBeenCalledWith({
    cwd: "/tmp/project",
    path: "/tmp/project/template.md",
    content: "# Flush before close\n"
  })
  expect(onSubmit).toHaveBeenCalledOnce()
})

test("delivery content and message style explain that they are independent choices", async () => {
  const task: ScheduledTask = {
    ...DEFAULT_TASK_DRAFT,
    id: "delivery-choice",
    name: "Delivery choice",
    larkNotify: true,
    larkTargets: [{ id: "oc_reports", name: "Reports", kind: "chat" }],
    nextRunAt: null,
    monitorSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
  renderDialog(vi.fn(), task)
  expect(screen.getByText(i18n.t("automation.deliveryChoiceIndependent"))).toBeTruthy()
  expect(screen.getByLabelText(i18n.t("automation.larkDeliveryMode"))).toBeTruthy()
  expect(screen.getByLabelText(i18n.t("automation.fieldLarkFormat"))).toBeTruthy()
})

test("script delivery hides app delivery controls and submits the advanced flag", async () => {
  const task: ScheduledTask = {
    ...DEFAULT_TASK_DRAFT,
    id: "script-delivery",
    name: "Script delivery",
    cwd: "/tmp/project",
    promptFile: "/tmp/project/template.md",
    larkNotify: true,
    larkTargets: [{ id: "oc_reports", name: "Reports", kind: "chat" }],
    nextRunAt: null,
    monitorSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
  const { onSubmit } = renderDialog(vi.fn(), task)
  expect(screen.getByLabelText(i18n.t("automation.larkDeliveryMode"))).toBeTruthy()
  fireEvent.click(screen.getByRole("radio", { name: new RegExp(i18n.t("automation.larkDeliveryScript")) }))
  expect(screen.queryByLabelText(i18n.t("automation.larkDeliveryMode"))).toBeNull()
  expect(screen.getByText(i18n.t("automation.larkScriptSendWarning"))).toBeTruthy()
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ larkScriptSend: true })
})

test("app delivery can turn validation off and send the final reply without a manifest", async () => {
  const task: ScheduledTask = {
    ...DEFAULT_TASK_DRAFT,
    id: "no-validation",
    name: "No validation",
    cwd: "/tmp/project",
    promptFile: "/tmp/project/template.md",
    larkNotify: true,
    larkTargets: [{ id: "oc_reports", name: "Reports", kind: "chat" }],
    nextRunAt: null,
    monitorSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
  const { onSubmit } = renderDialog(vi.fn(), task)
  expect(screen.getByLabelText(i18n.t("automation.larkDeliveryMode"))).toBeTruthy()
  fireEvent.click(screen.getByRole("switch", { name: i18n.t("automation.larkValidate") }))
  expect(screen.getByLabelText(i18n.t("automation.larkDeliveryMode"))).toBeTruthy()
  expect(screen.queryByRole("switch", { name: i18n.t("automation.larkRequireImages") })).toBeNull()
  expect(screen.getByText(i18n.t("automation.larkValidateOffHint"))).toBeTruthy()
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({ larkValidate: false })
})

test("new tasks require artifact images and save configurable required sections", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue(SIGNED_IN)
  const { onSubmit } = renderDialog()
  await fillRequiredFields()
  await screen.findByRole("button", { name: "Remove 测试同学" })

  expect(screen.getByLabelText(i18n.t("automation.larkDeliveryMode"))).toHaveValue("artifact")
  expect(screen.getByRole("switch", { name: i18n.t("automation.larkRequireImages") })).toHaveAttribute(
    "aria-checked",
    "true"
  )
  fireEvent.change(screen.getByLabelText(i18n.t("automation.larkRequiredSections")), {
    target: { value: "  Conclusion\nNext actions  " }
  })

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
    larkDeliveryMode: "artifact",
    larkRequireImages: true,
    larkRequiredSections: "Conclusion\nNext actions",
    larkAlertOnFailure: true
  })
})

test("saved template instructions and delivery validation settings are restored", () => {
  const task: ScheduledTask = {
    ...DEFAULT_TASK_DRAFT,
    id: "configured-task",
    name: "Configured report",
    cwd: "/tmp/project",
    promptFile: "/tmp/project/template.md",
    instruction: "Summarize the completed report.",
    larkNotify: true,
    larkTargets: [{ id: "oc_reports", name: "Reports", kind: "chat" }],
    larkDeliveryMode: "artifact",
    larkRequireImages: false,
    larkRequiredSections: "Conclusion\nActions",
    larkAlertOnFailure: false,
    nextRunAt: null,
    monitorSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
  renderDialog(vi.fn(), task)

  expect(screen.getByLabelText(i18n.t("automation.fieldInstruction"))).toHaveValue(task.instruction)
  expect(screen.getByLabelText(i18n.t("automation.larkDeliveryMode"))).toHaveValue("artifact")
  expect(screen.getByRole("switch", { name: i18n.t("automation.larkRequireImages") })).toHaveAttribute(
    "aria-checked",
    "false"
  )
  expect(screen.getByLabelText(i18n.t("automation.larkRequiredSections"))).toHaveValue(task.larkRequiredSections)
  expect(screen.getByRole("switch", { name: i18n.t("automation.larkAlertOnFailure") })).toHaveAttribute(
    "aria-checked",
    "false"
  )
})

test("legacy tasks keep text-only delivery and do not inherit required-image checks", async () => {
  const task: ScheduledTask = {
    ...DEFAULT_TASK_DRAFT,
    id: "legacy-task",
    name: "Existing report",
    cwd: "/tmp/project",
    promptFile: "/tmp/project/prompt.md",
    larkNotify: true,
    larkTargets: [{ id: "oc_reports", name: "Reports", kind: "chat" }],
    nextRunAt: null,
    monitorSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
  delete task.instruction
  delete task.larkDeliveryMode
  delete task.larkRequireImages
  delete task.larkRequiredSections
  delete task.larkAlertOnFailure
  const { onSubmit } = renderDialog(vi.fn(), task)

  const mode = screen.getByLabelText(i18n.t("automation.larkDeliveryMode"))
  expect(mode).toHaveValue("summary")
  expect(screen.queryByRole("switch", { name: i18n.t("automation.larkRequireImages") })).toBeNull()
  expect(screen.getByRole("switch", { name: i18n.t("automation.larkAlertOnFailure") })).toHaveAttribute(
    "aria-checked",
    "true"
  )
  fireEvent.change(mode, { target: { value: "artifact" } })
  expect(screen.getByRole("switch", { name: i18n.t("automation.larkRequireImages") })).toHaveAttribute(
    "aria-checked",
    "false"
  )
  fireEvent.change(mode, { target: { value: "summary" } })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
    instruction: "",
    larkDeliveryMode: "summary",
    larkRequireImages: false,
    larkRequiredSections: "",
    larkAlertOnFailure: true
  })
})

test("private failure alerts can remain enabled with result delivery switched off", async () => {
  const { onSubmit } = renderDialog()
  await fillRequiredFields()
  const broadcast = screen.getByRole("switch", { name: "Bot broadcast" })
  const alert = screen.getByRole("switch", { name: i18n.t("automation.larkAlertOnFailure") })

  expect(broadcast).toHaveAttribute("aria-checked", "false")
  expect(alert).toHaveAttribute("aria-checked", "true")
  expect(screen.getByText(i18n.t("automation.larkAlertLoginRequired"))).toBeTruthy()
  fireEvent.click(alert)
  expect(alert).toHaveAttribute("aria-checked", "false")
  fireEvent.click(alert)
  expect(alert).toHaveAttribute("aria-checked", "true")
  expect(screen.queryByLabelText(i18n.t("automation.larkDeliveryMode"))).toBeNull()

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
    larkNotify: false,
    larkTargets: [],
    larkAlertOnFailure: true
  })
})

test("private failure alerts display the signed-in user separately from result recipients", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue(SIGNED_IN)
  renderDialog()
  await screen.findByRole("button", { name: "Remove 测试同学" })
  fireEvent.click(screen.getByRole("switch", { name: "Bot broadcast" }))

  expect(screen.getByText(i18n.t("automation.larkAlertSelf", { name: "测试同学" }))).toBeTruthy()
  expect(screen.getByRole("switch", { name: i18n.t("automation.larkAlertOnFailure") })).toHaveAttribute(
    "aria-checked",
    "true"
  )
  expect(screen.queryByRole("button", { name: /add recipient/i })).toBeNull()
})

test("a task without a project folder opens the required-field reminder and cannot be submitted", async () => {
  const { onSubmit } = renderDialog()
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "交易日切片更新" } })

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(screen.getByText("Choose a project folder")).toBeTruthy()
  expect(onSubmit).not.toHaveBeenCalled()
})

test("a project folder without a prompt Markdown file opens the prompt reminder", async () => {
  const { onSubmit } = renderDialog()
  fireEvent.change(screen.getByLabelText("Task name"), { target: { value: "交易日切片更新" } })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Choose project folder" }))
  })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(screen.getByText("Choose a prompt Markdown file")).toBeTruthy()
  expect(onSubmit).not.toHaveBeenCalled()
})

test("an executed task locks the project folder but keeps the prompt file editable", () => {
  const task: ScheduledTask = {
    ...DEFAULT_TASK_DRAFT,
    id: "locked-task",
    cwd: "/tmp/project",
    promptFile: "/tmp/project/prompt.md",
    nextRunAt: null,
    monitorSessionId: "session-1",
    createdAt: 0,
    updatedAt: 0
  }
  renderDialog(vi.fn(), task, true)
  expect((screen.getByRole("button", { name: "Choose project folder" }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(/project folder is locked/i)).toBeTruthy()
  expect((screen.getByRole("button", { name: "Choose MD file" }) as HTMLButtonElement).disabled).toBe(false)
})

test("the removed WeCom placeholder is no longer offered", () => {
  renderDialog()
  expect(screen.queryByText("Push messages to WeCom")).toBeNull()
  // Following the default model is still the out-of-the-box choice.
  expect((screen.getByLabelText("Model") as HTMLSelectElement).value).toBe("")
})

test("the dialog keeps the shared translucent overlay surface", () => {
  renderDialog()
  const dialog = screen.getByRole("dialog")
  expect(dialog).toHaveClass("bg-popover")
  expect(dialog).not.toHaveClass("bg-background")
})

test("effort comes from the selected model and fast mode is GPT-only", async () => {
  const { onSubmit } = renderDialog()
  await fillRequiredFields()

  // Nothing to pick before a model is chosen: the ladder belongs to the model.
  const effort = screen.getByLabelText("Reasoning effort") as HTMLSelectElement
  expect(effort.disabled).toBe(true)
  expect((screen.getByLabelText("Fast mode") as HTMLSelectElement).disabled).toBe(true)

  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gpt-6.1-sol" } })
  await act(async () => undefined)
  expect((screen.getByLabelText("Reasoning effort") as HTMLSelectElement).disabled).toBe(false)
  expect(screen.getByRole("option", { name: "high" })).toBeTruthy()
  expect((screen.getByLabelText("Fast mode") as HTMLSelectElement).disabled).toBe(false)

  fireEvent.change(screen.getByLabelText("Reasoning effort"), { target: { value: "high" } })
  fireEvent.change(screen.getByLabelText("Fast mode"), { target: { value: "on" } })
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })

  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
    model: "gpt-6.1-sol",
    effort: "high",
    fastMode: true
  })
})

test("switching to a non-GPT model clears the effort and hides fast mode", async () => {
  const { onSubmit } = renderDialog()
  await fillRequiredFields()

  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gpt-6.1-sol" } })
  await act(async () => undefined)
  fireEvent.change(screen.getByLabelText("Reasoning effort"), { target: { value: "high" } })
  fireEvent.change(screen.getByLabelText("Fast mode"), { target: { value: "on" } })

  // Qwen has no ladder in this fixture: keeping "high" would send an option it does not accept.
  fireEvent.change(screen.getByLabelText("Model"), { target: { value: "gateway:qwen:qwen-flash" } })
  await act(async () => undefined)
  expect(screen.queryByRole("option", { name: "On" })).toBeNull()

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
    model: "gateway:qwen:qwen-flash",
    effort: "",
    fastMode: false
  })
})

test("with no resolved Lark account yet, delivery stays off until it is switched on", async () => {
  const { onSubmit } = renderDialog()
  await fillRequiredFields()

  fireEvent.click(screen.getByLabelText("Bot broadcast"))
  await act(async () => undefined)

  // Turning it on reveals the identity choice; targets are loaded lazily from the CLI.
  expect(screen.getByLabelText("Send as")).toBeTruthy()
  // Nothing selected yet: the dialog says so instead of saving a task that silently sends nowhere.
  expect(screen.getByText(/nothing will be sent/i)).toBeTruthy()

  // Delivery is on but no recipient has been selected: saving would create a task that
  // silently never sends anything, so the dialog must not let it through.
  expect(screen.getByRole("button", { name: /confirm/i }).hasAttribute("disabled")).toBe(true)
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(onSubmit).not.toHaveBeenCalled()
})

test("a new task pushes to Lark by default, addressed to the signed-in user", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue(SIGNED_IN)
  const { onSubmit } = renderDialog()
  await fillRequiredFields()

  // 默认开：不用点任何东西，收件人就是授权人本人。
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Bot broadcast" }).getAttribute("aria-checked")).toBe("true")
  )
  expect(screen.getByLabelText("Send as")).toBeTruthy()
  expect(screen.getByLabelText(i18n.t("automation.fieldLarkFormat"))).toHaveValue("markdown")
  // 收件人是异步补进来的（读 CLI 登录态 → 自动填本人），提交前等 chip 出现，别在两次更新之间点。
  await waitFor(() => expect(screen.getByText("测试同学")).toBeTruthy())
  expect(screen.getByRole("switch", { name: "Send to me as the agent" }).getAttribute("aria-checked")).toBe("true")

  fireEvent.change(screen.getByLabelText(i18n.t("automation.fieldLarkFormat")), { target: { value: "text" } })

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }))
  })
  expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
    larkNotify: true,
    larkIdentity: "bot",
    larkMessageFormat: "text",
    larkTargets: [{ id: "ou_self", name: "测试同学", kind: "user" }]
  })
})

test("the message format explains native rich-text capabilities and changes its hint for literal text", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue(SIGNED_IN)
  renderDialog()
  const format = await screen.findByLabelText(i18n.t("automation.fieldLarkFormat"))
  expect(format).toHaveValue("markdown")
  expect(screen.getByRole("option", { name: "Feishu rich text (recommended)" })).toBeTruthy()
  expect(screen.getByText(/Only changes rendering in Feishu.*tables and links/)).toBeTruthy()
  fireEvent.change(format, { target: { value: "text" } })
  expect(screen.getByText(/Markdown markers remain literal/)).toBeTruthy()
  expect(screen.queryByText(/Only changes rendering in Feishu.*tables and links/)).toBeNull()
})

test("the self-delivery switch removes and restores the signed-in user", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue(SIGNED_IN)
  renderDialog()
  await fillRequiredFields()

  const selfSwitch = await screen.findByRole("switch", { name: "Send to me as the agent" })
  await waitFor(() => expect(selfSwitch.getAttribute("aria-checked")).toBe("true"))
  fireEvent.click(selfSwitch)
  expect(selfSwitch.getAttribute("aria-checked")).toBe("false")
  expect(screen.queryByRole("button", { name: "Remove 测试同学" })).toBeNull()

  fireEvent.click(selfSwitch)
  expect(selfSwitch.getAttribute("aria-checked")).toBe("true")
  expect(screen.getByRole("button", { name: "Remove 测试同学" })).toBeTruthy()
})

test("without the Lark CLI the toggle is disabled and points at the component installer", async () => {
  larkApi.status.mockResolvedValue({ available: false, cliPath: "", version: null, hint: "" })
  larkApi.auth.mockResolvedValue({
    loggedIn: false,
    brand: null,
    appId: null,
    defaultIdentity: null,
    identities: []
  })
  renderDialog()

  await waitFor(() => expect(screen.getByText(/not installed on this machine/i)).toBeTruthy())
  const toggle = screen.getByRole("switch", { name: "Bot broadcast" })
  // Base UI 把禁用态放在 data-disabled 上，不是原生 disabled 属性。
  expect(toggle.hasAttribute("disabled") || toggle.hasAttribute("data-disabled")).toBe(true)
  expect(screen.getByRole("button", { name: "Install" })).toBeTruthy()
  // 没装 CLI 就不该默认开：否则每个新任务都带一个必然发不出去的动作。
  expect(toggle.getAttribute("aria-checked")).toBe("false")
})

test("switching to user identity starts the send_as_user authorization flow", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue(SIGNED_IN)
  larkApi.login.mockResolvedValue({
    verificationUrl: "https://example.com/lark-auth",
    deviceCode: "device-1",
    userCode: "CODE-1",
    expiresIn: 600
  })
  larkApi.complete.mockResolvedValue({ ok: true, message: "" })
  renderDialog()

  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Bot broadcast" }).getAttribute("aria-checked")).toBe("true")
  )
  fireEvent.click(screen.getByRole("switch", { name: "Use user identity" }))

  await waitFor(() => expect(larkApi.login).toHaveBeenCalledWith({ scopes: ["im:message.send_as_user"] }))
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Use user identity" }).getAttribute("aria-checked")).toBe("true")
  )
  expect(screen.getByRole("switch", { name: "Use agent identity" }).getAttribute("aria-checked")).toBe("false")
})

test("closing the user-identity authorization dialog leaves the agent identity checked", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue(SIGNED_IN)
  // Leave the device flow pending so the dialog stays open until the user closes it.
  larkApi.login.mockImplementation(() => new Promise(() => {}))
  renderDialog()

  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Bot broadcast" }).getAttribute("aria-checked")).toBe("true")
  )
  fireEvent.click(screen.getByRole("switch", { name: "Use user identity" }))
  const dialog = await screen.findByTestId("lark-user-permission")
  expect(within(dialog).getByText("Authorize user identity")).toBeTruthy()
  fireEvent.click(within(dialog).getAllByRole("button", { name: "Close" })[0]!)

  expect(screen.getByRole("switch", { name: "Use user identity" }).getAttribute("aria-checked")).toBe("false")
  expect(screen.getByRole("switch", { name: "Use agent identity" }).getAttribute("aria-checked")).toBe("true")
})

test("user identity switches immediately when the send_as_user scope is already granted", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue({
    ...SIGNED_IN,
    identities: SIGNED_IN.identities.map((identity) =>
      identity.kind === "user" ? { ...identity, scopes: ["im:message.send_as_user"] } : identity
    )
  })
  renderDialog()

  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Bot broadcast" }).getAttribute("aria-checked")).toBe("true")
  )
  fireEvent.click(screen.getByRole("switch", { name: "Use user identity" }))
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Use user identity" }).getAttribute("aria-checked")).toBe("true")
  )
  expect(larkApi.login).not.toHaveBeenCalled()
})

test("new tasks no longer offer or persist a private empty-report notice", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue(SIGNED_IN)
  const { onSubmit } = renderDialog()
  await fillRequiredFields()
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Bot broadcast" }).getAttribute("aria-checked")).toBe("true")
  )
  expect(screen.queryByRole("switch", { name: "Notify me privately when there is no report body" })).toBeNull()
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: /confirm/i })
  await waitFor(() => expect(confirm.disabled).toBe(false))
  await act(async () => {
    fireEvent.click(confirm)
  })
  expect(onSubmit).toHaveBeenCalledTimes(1)
  expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty("larkEmptyResultNoticeToSelf")
})

test("advanced settings are always visible, with one home for model / effort / fast", () => {
  renderDialog()

  // No collapsible wrapper and no section title (the flat redesign dropped it): the Lark switch is
  // in the DOM before any click, and every run control is editable right away.
  expect(screen.getByLabelText("Bot broadcast")).toBeTruthy()
  // Effort / fast used to be duplicated inside the collapsed section. One editable control each.
  expect(screen.getAllByLabelText("Model")).toHaveLength(1)
  expect(screen.getAllByLabelText("Reasoning effort")).toHaveLength(1)
  expect(screen.getAllByLabelText("Fast mode")).toHaveLength(1)
})

test("editing an existing task opens advanced settings without an extra click", () => {
  const task: ScheduledTask = {
    ...DEFAULT_TASK_DRAFT,
    id: "task-1",
    nextRunAt: null,
    monitorSessionId: null,
    createdAt: 0,
    updatedAt: 0,
    larkNotify: true
  }
  renderDialog(vi.fn(), task)

  expect(screen.getByLabelText("Bot broadcast")).toBeTruthy()
  // Turning it on for an existing task reveals the delivery fields without touching a collapse.
  expect(screen.getByLabelText("Send as")).toBeTruthy()
  expect(screen.getByText("Recipients")).toBeTruthy()
})

test("the recipient list stays folded until 添加对象 is clicked, and each open refreshes it", async () => {
  larkApi.status.mockResolvedValue(CLI_READY)
  larkApi.auth.mockResolvedValue(SIGNED_IN)
  larkApi.targets.mockResolvedValue([{ id: "oc_daily", name: "运营日报群", kind: "chat" }])
  renderDialog()

  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "Bot broadcast" }).getAttribute("aria-checked")).toBe("true")
  )
  // 折叠态：只有已选目标 + 添加对象这一个按钮，没有 tab / 搜索框，也还没去问 CLI 要群列表。
  expect(screen.queryByText("Chats")).toBeNull()
  expect(larkApi.targets).not.toHaveBeenCalled()

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /add recipient/i }))
  })
  expect(screen.getByText("Chats")).toBeTruthy()
  await waitFor(() => expect(larkApi.targets).toHaveBeenCalledTimes(1))
  expect(await screen.findByText("运营日报群")).toBeTruthy()

  // 收起再点开 = 重新拉一次，不吃上一轮的缓存。
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /add recipient/i }))
  })
  expect(screen.queryByText("Chats")).toBeNull()
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /add recipient/i }))
  })
  await waitFor(() => expect(larkApi.targets).toHaveBeenCalledTimes(2))
})

test("运行模型下拉复用统一出口的分组 / 清洗名 / 可用性，不再自建清单", () => {
  renderDialog()
  const select = screen.getByLabelText("Model") as HTMLSelectElement
  // 分组名与顺序直接来自 `useModelOptions().groups`，弹窗不再按 groupId 自建一份。
  const groupLabels = [...select.querySelectorAll("optgroup")].map((node) => node.label)
  expect(groupLabels).toEqual(["ChatGPT", "Qwen"])

  const rows = [...select.querySelectorAll("option")]
  const labels = rows.map((node) => node.textContent ?? "")
  expect(labels).toContain("GPT 6.1 Sol")
  expect(labels).toContain("6.1 Terra")
  expect(labels).toContain("Qwen Flash")
  // 出口已清洗：没有星号别名，也没有「可能不可用 / 未验证」。
  expect(labels.join(" ")).not.toContain("*")
  expect(labels.join(" ")).not.toContain("may be unavailable")

  // 可用性只认出口的 `available` 正证据，不在这里另做猜测。
  expect(rows.find((node) => node.value === "gpt-6.1-terra")?.disabled).toBe(true)
  expect(rows.find((node) => node.value === "gpt-6.1-sol")?.disabled).toBe(false)
})
