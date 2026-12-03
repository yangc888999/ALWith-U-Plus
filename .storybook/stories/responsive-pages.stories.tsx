import type { Meta, StoryObj } from "@storybook/react-vite"
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks"
import { fn } from "storybook/test"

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
import { CustomProviderEditor, ProviderRow } from "../../src/features/settings/sections/provider-section"
import { SettingsPageHeader } from "../../src/features/settings/sections/shared"
import { TrackpadRow } from "../../src/features/settings/sections/trackpad-row"
import { VoiceSection } from "../../src/features/settings/sections/voice-section"
import { EditorSettingsSection } from "../../src/features/workspace/editor-settings-dialog"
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
  section?: keyof typeof sections | "provider" | "customProvider" | "automation" | "meetings" | "welcome"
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
      : section === "customProvider"
        ? { label: "自定义模型", Component: CustomProviderPreview }
        : sections[section]
  const body = (
    <section className="settings-content mx-auto w-full max-w-4xl">
      <SettingsPageHeader title={selected.label} desc="本地测试数据，仅验证真实组件的布局与可操作区域。" />
      <div className="settings-page-body">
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
export const General: Story = { args: { section: "general" } }
export const Appearance: Story = { args: { section: "appearance" } }
export const Account: Story = { args: { section: "account" } }
export const Computer: Story = { args: { section: "computer" } }
export const Voice: Story = { args: { section: "voice" } }
export const Trackpad: Story = { args: { section: "trackpad" } }
export const Editor: Story = { args: { section: "editor" } }
export const About: Story = { args: { section: "about" } }
export const Provider: Story = { args: { section: "provider" } }
export const Automation: Story = { args: { section: "automation" } }
export const Meetings: Story = { args: { section: "meetings" } }
export const Welcome: Story = { args: { section: "welcome" } }
export const CustomProvider: Story = { args: { section: "customProvider" } }
