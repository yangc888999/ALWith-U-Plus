import { CONTRACT_VERSION, type Snapshot } from "@alwith/module-drive"
import { mockIPC } from "@tauri-apps/api/mocks"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { expect, userEvent, waitFor, within } from "storybook/test"

import { Input } from "../../src/components/ui/input"
import { usePlatformAuth } from "../../src/features/auth/store"
import { drive, DriveDeleteConfirmation, DriveStatus } from "../../src/features/drive/drive"

const snapshot: Snapshot = {
  version: CONTRACT_VERSION,
  generation: 1,
  sequence: 1,
  configured: true,
  running: true,
  baseUrl: "https://example.invalid",
  localRoot: "/preview/drive",
  webBaseUrl: null,
  status: {
    state: { kind: "syncing" },
    pending: 2,
    uploading: 1,
    downloading: 2,
    synced: 18,
    failed: 0,
    conflicts: [],
    errors: [],
    lastSyncAt: null,
    pushConnected: true
  },
  roots: [],
  files: [],
  projects: [],
  pendingDeletes: [],
  error: null
}

const meta = {
  title: "Drive/Sync Status",
  component: DriveStatus,
  globals: { locale: "zh-CN", theme: "light" },
  parameters: { layout: "fullscreen" },
  beforeEach: async ({ id }) => {
    const previewSnapshot = id.endsWith("--mass-delete-review")
      ? { ...snapshot, pendingDeletes: [{ projectId: 1, drivePath: "Example project / Reports", count: 94 }] }
      : snapshot
    const { isAuthenticated, user } = usePlatformAuth.getState()
    usePlatformAuth.setState({
      isAuthenticated: true,
      user: { user_uuid: "preview", nickname: "Preview", login_email: "preview@finture.id" }
    })
    mockIPC((command, args) => {
      if (command === "plugin:event|listen") return 1
      if (command === "plugin:event|unlisten" || command === "plugin:log|log") return
      if (command === "plugin:alwith-drive|request") {
        const { request } = args as { request: { type: string } }
        if (request.type === "snapshot") return { type: "snapshot", data: previewSnapshot }
        if (request.type === "failedUploads") return { type: "failedUploads", data: [] }
      }
      throw new Error(`Unsupported Drive preview IPC: ${command}`)
    })
    await drive.attach()
    return () => {
      drive.dispose()
      usePlatformAuth.setState({ isAuthenticated, user })
    }
  },
  decorators: [(Story) => <div className="flex h-dvh items-end justify-end p-4"><Story /></div>]
} satisfies Meta<typeof DriveStatus>

export default meta
type Story = StoryObj<typeof meta>

export const DismissWhileSyncing: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    const trigger = within(canvasElement).getByRole("button")
    await userEvent.click(trigger)
    const panel = await page.findByRole("dialog")
    await userEvent.click(within(panel).getByRole("button", { name: /关闭|close/i }))
    await waitFor(() => expect(page.queryByRole("dialog")).not.toBeInTheDocument())
    await userEvent.click(trigger)
    await expect(await page.findByRole("dialog")).toBeVisible()
  }
}

export const MassDeleteReview: Story = {
  render: () => (
    <div className="flex h-full w-full flex-col justify-between">
      <Input aria-label="Work area" />
      <DriveDeleteConfirmation />
      <div className="self-end"><DriveStatus /></div>
    </div>
  )
}
