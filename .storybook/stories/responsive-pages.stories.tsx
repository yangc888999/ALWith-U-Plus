import type { Meta, StoryObj } from "@storybook/react-vite"
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks"
import { expect, fn, within } from "storybook/test"

import { AuxWindowShell } from "../../src/components/alwith-ui/aux-window-shell"
import { Pane } from "../../src/components/alwith-ui/pane"
import { Button } from "../../src/components/ui/button"
import { AutomationPage } from "../../src/features/automation/automation-page"
import { reloadFromStorage } from "../../src/features/automation/task-store"
import { DraftChat } from "../../src/features/chat/draft-chat"
import { MeetingsPage } from "../../src/features/groups/meetings-page"
import { AboutSection } from "../../src/features/settings/sections/about-section"
import { AccountSection } from "../../src/features/settings/sections/account-section"
import { AppearanceSection } from "../../src/features/settings/sections/appearance-section"
import { ComputerSection } from "../../src/features/settings/sections/computer-section"
import { GeneralSection } from "../../src/features/settings/sections/general-section"
import { OperationPermissionCenter } from "../../src/features/settings/sections/operation-permission-center"
import { ProviderReliabilitySettings } from "../../src/features/settings/sections/provider-reliability"
import { CustomProviderEditor, ProviderRow } from "../../src/features/settings/sections/provider-section"
import { SettingsCard, SettingsPageHeader } from "../../src/features/settings/sections/shared"
import { TrackpadRow } from "../../src/features/settings/sections/trackpad-row"
import { VoiceSection } from "../../src/features/settings/sections/voice-section"
import { EditorSettingsSection } from "../../src/features/workspace/editor-settings-dialog"
import { fetchOpenRouterCatalog } from "../../src/lib/openrouter-catalog"
import { ALL_PROVIDERS } from "../../src/lib/providers"
import "../../src/features/settings/settings.css"

const sections = {
  general: { label: "通用", Component: GeneralSection },
  appearance: { label: "外观", Component: AppearanceSection },
  account: { label: "账号", Component: AccountSection },
  computer: { label: "电脑操作", Component: ComputerSection },
  voice: { label: "语音", Component: VoiceSection },
  trackpad: { label: "触控板", Component: TrackpadRow },
  editor: { label: "编辑器", Component: EditorSettingsSection },
  about: { label: "关于", Component: AboutSection }
}

const automation = {
  tasks: Array.from({ length: 3 }, (_, index) => ({
    id: `responsive-preview-${index}`,
    name: `响应式预览任务 ${index + 1}：每日经营分析与图片推送`,
    prompt: "根据模板生成结论和截图，仅在验收通过后发送；这是本地界面预览，不执行任务。",
    cwd: "/preview/long-project-name/daily-analysis",
    enabled: false,
    repeat: "daily",
    time: "08:00",
    intervalMinutes: 60,
    createdAt: 1,
    updatedAt: 1,
    nextRunAt: null
  })),
  runs: []
}

function ProviderPreview() {
  const provider = ALL_PROVIDERS.find((entry) => entry.id === "qwen")!
  return (
    <ProviderRow
      provider={provider}
      revision={1}
      busy={false}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      models={[
        {
          api_id: "qwen-long-model-id-with-a-deliberately-wide-name",
          label: "Qwen 模型配置与推理参数预览",
          contextWindow: 128000
        },
        { api_id: "qwen-flash", label: "Qwen Flash", contextWindow: 128000 }
      ]}
      onSave={fn(async () => null)}
      onSaveModels={fn(async (_revision, models) => models)}
    />
  )
}

const openRouterPreviewModels = [
  { api_id: "preview/meta:free", label: "Meta: Muse Ember 1.1 (free)", enabled: false },
  { api_id: "preview/recursive:free", label: "Recursive: Flint Latest (free)" },
  { api_id: "preview/router", label: "Free Models Router" },
  { api_id: "preview/disabled:free", label: "Older free model", enabled: false }
]
const openRouterPreviewCatalog = JSON.stringify({
  data: openRouterPreviewModels.map((model, index) => ({
    id: model.api_id,
    created: Date.UTC(2026, 11 - index, 8) / 1000,
    pricing: { prompt: "0", completion: "0" }
  }))
})

function OpenRouterProviderPreview() {
  const provider = ALL_PROVIDERS.find((entry) => entry.id === "openrouter")!
  const featured = openRouterPreviewModels[0]!.api_id
  return (
    <ProviderRow
      provider={provider}
      revision={1}
      busy={false}
      active={false}
      saved={{ configured: true, disabled: false, region: null, base_url: null, protocol: "responses" }}
      models={openRouterPreviewModels}
      newModelIds={[featured]}
      freeProfiles={new Map([[featured, { id: featured, score: 75, recommended: true, multimodal: true }]])}
      onSave={fn(async () => null)}
      onSaveModels={fn(async (_revision, models) => models)}
    />
  )
}

function CustomProviderPreview() {
  return (
    <CustomProviderEditor
      revision={1}
      busy={false}
      active={false}
      provider={{
        id: "preview-custom",
        name: "自定义模型服务预览",
        baseUrl: "https://example.invalid/v1",
        models: [{ api_id: "custom-model-with-a-long-identifier", label: "自定义长名称模型", contextWindow: 128000 }]
      }}
      onSaved={fn()}
      onSave={fn(async () => true)}
    />
  )
}

function SettingsPreview({
  section = "general",
  paneOnly = false
}: {
  section?: keyof typeof sections | "provider" | "openRouter" | "customProvider" | "automation" | "meetings" | "welcome"
  paneOnly?: boolean
}) {
  if (section === "welcome")
    return (
      <div className="h-screen">
        <DraftChat
          owner="main"
          publishDraft={false}
          cwd={null}
          onCwdChange={fn()}
          onCreated={fn()}
          onSendingChange={fn()}
          onAuthRequired={fn()}
          providerSnapshot={null}
          onNewChat={fn()}
        />
      </div>
    )
  if (section === "meetings")
    return (
      <div className="h-screen">
        <MeetingsPage onSelect={fn()} onNewChat={fn()} />
      </div>
    )
  if (section === "automation")
    return (
      <div className="h-screen">
        <AutomationPage onOpenExtensions={fn()} />
      </div>
    )
  const selected =
    section === "provider"
      ? { label: "模型配置", Component: ProviderPreview }
      : section === "openRouter"
        ? { label: "OpenRouter", Component: OpenRouterProviderPreview }
        : section === "customProvider"
          ? { label: "自定义模型", Component: CustomProviderPreview }
          : sections[section]
  const body = (
    <section className="settings-content mx-auto w-full max-w-4xl">
      <SettingsPageHeader title={selected.label} desc="本地测试数据，仅验证真实组件的布局与可操作区域。" />
      <div className="settings-page-body">
        {(section === "provider" || section === "openRouter" || section === "customProvider") && (
          <h2 className="sr-only">供应商</h2>
        )}
        <selected.Component />
      </div>
    </section>
  )
  if (paneOnly) return <div className="h-screen min-w-0 overflow-y-auto p-4">{body}</div>
  return (
    <AuxWindowShell
      className="settings-window"
      sidebarClassName="settings-sidebar w-60"
      sidebar={
        <nav className="flex flex-col gap-1 p-3">
          {Object.entries(sections).map(([id, entry]) => (
            <Button key={id} variant={id === section ? "secondary" : "ghost"} className="justify-start">
              {entry.label}
            </Button>
          ))}
        </nav>
      }
    >
      <Pane viewportClassName="px-6 pt-5 pb-10">{body}</Pane>
    </AuxWindowShell>
  )
}

const meta = {
  title: "Responsive/Pages",
  component: SettingsPreview,
  args: { paneOnly: false },
  globals: { locale: "zh-CN", theme: "light" },
  parameters: { layout: "fullscreen" },
  beforeEach: () => {
    mockWindows("settings")
    mockIPC((command) => {
      if (
        ["plugin:log|log", "plugin:event|unlisten", "plugin:event|emit_to", "plugin:app|set_app_theme"].includes(
          command
        )
      )
        return
      if (command === "plugin:event|listen") return 1
      if (command === "skills_list" || command === "rob_models_list") return []
      if (command === "rob_models_read_config") return null
      if (command === "settings_request")
        return { revision: 100, values: { "appearance.theme": "light" }, browserMigrated: true }
      if (command === "quick_chat_directory") return "/preview/Chats"
      if (command === "fetch_text") return openRouterPreviewCatalog
      if (command === "autostart_status") return false
      if (command === "store_entries") return { state: automation }
      if (command === "store_set") return
      if (command === "plugin:app|version") return "1.8.8"
      if (command === "codex_version") return "0.172.0"
      if (command === "lark_cli_status") return { available: false, cliPath: null, version: null, hint: "Preview only" }
      throw new Error(`Unsupported responsive preview IPC: ${command}`)
    })
    localStorage.setItem("alwith.automation.v1", JSON.stringify(automation))
    reloadFromStorage()
  }
} satisfies Meta<typeof SettingsPreview>
export default meta
type Story = StoryObj<typeof meta>

const checkModelTableFits: NonNullable<Story["play"]> = async ({ canvasElement }) => {
  const table = canvasElement.querySelector<HTMLElement>(".settings-model-table")
  if (table === null) throw new Error("Missing model table")
  const rows = Array.from(table.querySelectorAll<HTMLElement>(".settings-model-table-grid"))
  await expect(rows.length).toBeGreaterThan(1)
  const previousWidth = table.style.inlineSize
  const root = table.ownerDocument.documentElement
  const previousFontSize = root.style.fontSize
  try {
    for (const [width, fontSize] of [[510, 16], [417, 22], [320, 16], [320, 22]]) {
      table.style.inlineSize = `${width}px`
      root.style.fontSize = `${fontSize}px`
      const bounds = table.getBoundingClientRect()
      await expect(table.scrollWidth).toBeLessThanOrEqual(table.clientWidth)
      for (const row of rows) {
        const cells = Array.from(row.children, (child) => child.getBoundingClientRect())
        await expect(cells).toHaveLength(6)
        const name = cells[1]!
        const center = (name.top + name.bottom) / 2
        for (const cell of cells) {
          await expect(cell.left).toBeGreaterThanOrEqual(bounds.left)
          await expect(cell.right).toBeLessThanOrEqual(bounds.right)
          await expect(Math.abs((cell.top + cell.bottom) / 2 - center)).toBeLessThan(1)
        }
      }
    }
  } finally {
    table.style.inlineSize = previousWidth
    root.style.fontSize = previousFontSize
  }
}

export const General: Story = { args: { section: "general" } }
export const Appearance: Story = { args: { section: "appearance" } }
export const Account: Story = { args: { section: "account" } }
export const Computer: Story = { args: { section: "computer" } }
export const ComputerPermissionsNarrow: Story = {
  args: { section: "computer" },
  globals: { theme: "dark" },
  render: () => (
    <div className="settings-page-body w-[340px] max-w-full p-3">
      <OperationPermissionCenter />
    </div>
  ),
  play: async ({ canvas }) => {
    const list = canvas.getByRole("list", { name: "权限" })
    await expect(list.closest(".settings-card")).toContainElement(canvas.getByRole("heading", { name: "权限" }))
    await expect(within(list).getAllByRole("listitem")).toHaveLength(6)
    await expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth)
  }
}
export const Voice: Story = { args: { section: "voice" } }
export const Trackpad: Story = { args: { section: "trackpad" } }
export const Editor: Story = { args: { section: "editor" } }
export const About: Story = { args: { section: "about" } }
export const Provider: Story = { args: { section: "provider" }, play: checkModelTableFits }

export const OpenAIConnectionCollapsed: Story = {
  args: { section: "provider" },
  globals: { theme: "dark" },
  render: () => (
    <div className="w-[520px] max-w-full p-3">
      <ProviderRow
        provider={ALL_PROVIDERS.find((entry) => entry.id === "openai")!}
        native
        revision={1}
        busy={false}
        active={false}
        saved={null}
        models={[{ api_id: "gpt-preview", label: "GPT Preview" }]}
        onSave={fn(async () => null)}
        onSaveModels={fn(async (_revision, models) => models)}
      />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    const disclosure = canvas.getByRole("button", { name: "连接设置" })
    await expect(disclosure).toHaveAttribute("aria-expanded", "false")
    await expect(canvas.queryByLabelText("API 密钥")).toBeNull()
    await userEvent.click(disclosure)
    const key = canvas.getByLabelText("API 密钥")
    await expect(key).toHaveAttribute("type", "password")
    await userEvent.click(canvas.getByRole("button", { name: "显示密钥" }))
    await expect(key).toHaveAttribute("type", "text")
    await userEvent.click(disclosure)
    await userEvent.click(disclosure)
    await expect(canvas.getByLabelText("API 密钥")).toHaveAttribute("type", "password")
  }
}

export const ProviderReliabilityNarrow: Story = {
  args: { section: "provider" },
  render: () => (
    <div className="w-[340px] max-w-full p-3">
      <SettingsCard title="连接与提醒" desc="分别设置通用网关的重试策略，以及 GPT 和 OpenRouter 的专属行为。">
        <ProviderReliabilitySettings />
      </SettingsCard>
    </div>
  ),
  play: async ({ canvas }) => {
    const global = canvas.getByRole("region", { name: "全局" })
    const gpt = canvas.getByRole("region", { name: "GPT" })
    const openRouter = canvas.getByRole("region", { name: "OpenRouter" })
    await expect(global.getBoundingClientRect().bottom).toBeLessThanOrEqual(gpt.getBoundingClientRect().top)
    await expect(gpt.getBoundingClientRect().bottom).toBeLessThanOrEqual(openRouter.getBoundingClientRect().top)
    const switches = canvas.getAllByRole("switch")
    await expect(switches).toHaveLength(4)
    for (const list of canvas.getAllByRole("list")) await expect(getComputedStyle(list).listStyleType).toBe("disc")
    for (const control of switches) {
      await expect(control.getBoundingClientRect().right).toBeCloseTo(switches[0]!.getBoundingClientRect().right, 0)
      await expect(control).toHaveAccessibleDescription()
    }
  }
}
export const OpenRouterModelRows: Story = {
  args: { section: "openRouter" },
  globals: { locale: "zh-CN", theme: "dark" },
  beforeEach: async () => {
    const key = "alwith:openrouter/catalog-v1"
    const saved = localStorage.getItem(key)
    const orderKey = "alwith:openrouter:disabled-model-order"
    const order = localStorage.getItem(orderKey)
    localStorage.removeItem(orderKey)
    await fetchOpenRouterCatalog()
    return () => {
      if (saved === null) localStorage.removeItem(key)
      else localStorage.setItem(key, saved)
      if (order === null) localStorage.removeItem(orderKey)
      else localStorage.setItem(orderKey, order)
    }
  },
  play: async (context) => {
    const { canvasElement, canvas, userEvent } = context
    const table = canvasElement.querySelector<HTMLElement>("[data-provider-model-table]")!
    const disclosure = canvas.getByRole("button", { name: /未启用/ })
    await expect(disclosure).toHaveAttribute("aria-expanded", "false")
    await expect(canvas.queryByText("Meta: Muse Ember 1.1 (free)")).toBeNull()
    await userEvent.click(disclosure)
    await checkModelTableFits(context)
    const row = canvas.getByText("Meta: Muse Ember 1.1 (free)").closest<HTMLElement>("[data-model-row]")!
    const name = row.querySelector<HTMLElement>("[data-model-name]")!
    const metadata = row.querySelector<HTMLElement>("[data-model-metadata]")!
    await expect(metadata.getBoundingClientRect().left).toBeCloseTo(name.getBoundingClientRect().left, 0)
    await expect(metadata.getBoundingClientRect().top).toBeGreaterThanOrEqual(name.getBoundingClientRect().bottom)
    await expect(metadata).toHaveTextContent("12-08新推荐多模态")
    const fills = Array.from(metadata.querySelectorAll("[data-model-tag]"), (tag) => getComputedStyle(tag).backgroundColor)
    await expect(new Set(fills).size).toBe(4)
    await expect(fills).not.toContain("rgba(0, 0, 0, 0)")
    const inactiveGrip = within(row).getByRole("button", { name: "拖动排序" })
    await expect(inactiveGrip).toHaveAttribute("aria-disabled", "false")
    inactiveGrip.focus()
    await userEvent.keyboard("{ArrowDown}")
    await expect(table.querySelectorAll("[data-model-name]")[2]).toHaveTextContent("Older free model")
    const first = table.querySelector<HTMLElement>("[data-model-row]")!
    const grip = within(first).getByRole("button", { name: "拖动排序" })
    grip.focus()
    await userEvent.keyboard("{ArrowDown}")
    await expect(table.querySelector("[data-model-name]")).toHaveTextContent("Free Models Router")
    await expect(grip).toHaveFocus()
  }
}
export const Automation: Story = { args: { section: "automation" } }
export const Meetings: Story = { args: { section: "meetings" } }
export const Welcome: Story = { args: { section: "welcome" } }
export const CustomProvider: Story = { args: { section: "customProvider" }, play: checkModelTableFits }
