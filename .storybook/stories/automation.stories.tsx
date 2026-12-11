import type { Meta, StoryObj } from "@storybook/react-vite"
import { mockIPC } from "@tauri-apps/api/mocks"
import { fn } from "storybook/test"

import { NewTaskDialog } from "../../src/features/automation/new-task-dialog"
import type { ScheduledTask } from "../../src/features/automation/types"

const template = `# 每日交易播报

## 结论
用真实数据说明昨日交易变化与需要执行的动作。

## 关键图表
生成本轮经营速览与交易趋势截图。

## 下一步
列出可以立即执行的行动。`

const task: ScheduledTask = {
  id: "preview-daily-report",
  name: "每日交易播报 · 结论与截图",
  prompt: "",
  promptFile: "/Projects/daily-report/每日播报模板.md",
  instruction:
    "按模板分析昨日交易，只给最终结论和关键图表截图；核对数据与图片后发送机器人测试群，不发送过程、报错或告警。",
  cwd: "/Projects/daily-report",
  fullAccess: true,
  model: "",
  effort: "",
  fastMode: false,
  larkNotify: true,
  larkTargets: [{ id: "oc_preview_robot_test", name: "机器人测试", kind: "chat" }],
  larkMessageFormat: "markdown",
  larkIdentity: "bot",
  larkDeliveryMode: "artifact",
  larkRequireImages: true,
  larkRequiredSections: "结论\n下一步",
  larkAlertOnFailure: true,
  repeat: "daily",
  intervalMinutes: 60,
  time: "08:05",
  validUntil: null,
  enabled: true,
  nextRunAt: null,
  monitorSessionId: null,
  createdAt: 1796131200000,
  updatedAt: 1796131200000
}

const meta = {
  title: "Automation/Delivery configuration",
  component: NewTaskDialog,
  globals: { locale: "zh-CN", theme: "dark" },
  parameters: { layout: "fullscreen" },
  args: {
    open: true,
    task,
    onOpenChange: fn(),
    onSubmit: fn(),
    onOpenExtensions: fn()
  },
  beforeEach: () => {
    const host = globalThis as typeof globalThis & { isTauri?: boolean }
    const previousTauri = host.isTauri
    host.isTauri = true
    mockIPC((command, payload) => {
      if (command === "plugin:log|log" || command === "plugin:event|unlisten" || command === "plugin:app|set_app_theme")
        return
      if (command === "plugin:event|listen") return 1
      if (command === "plugin:event|emit_to") return
      if (command === "read_text_file") {
        if (!payload || !("path" in payload) || payload.path !== task.promptFile) {
          throw new Error("Unexpected automation preview file")
        }
        return template
      }
      if (command === "automation_prompt_write") return null
      if (command === "lark_cli_status") {
        return { available: true, cliPath: "/usr/local/bin/lark-cli", version: "1.0.0", hint: "" }
      }
      if (command === "lark_cli_auth_status") {
        return {
          loggedIn: true,
          brand: "feishu",
          appId: "cli_preview",
          defaultIdentity: "bot",
          identities: [
            {
              kind: "user",
              available: true,
              status: "ready",
              userName: "Leo",
              openId: "ou_preview_self",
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
      }
      if (command === "lark_cli_targets") return task.larkTargets
      if (command === "providers_read") {
        return {
          revision: 1,
          appliedRevision: 1,
          providers: {},
          customProviders: [],
          managedProviders: [],
          builtInModels: {},
          status: "ready",
          error: null,
          managedError: null
        }
      }
      if (command === "enterprise_catalog") return null
      throw new Error(`Unexpected automation preview IPC command: ${command}`)
    })
    return () => {
      if (previousTauri === undefined) delete host.isTauri
      else host.isTauri = previousTauri
      mockIPC((command) => {
        if (command === "plugin:log|log") return
        throw new Error(`Unexpected Storybook IPC command: ${command}`)
      })
    }
  }
} satisfies Meta<typeof NewTaskDialog>

export default meta
type Story = StoryObj<typeof meta>

export const ArtifactDelivery: Story = {}
