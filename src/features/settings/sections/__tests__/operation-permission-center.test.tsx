import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeAll, beforeEach, expect, test, vi } from "vitest"

import { commands } from "@/bindings"
import { initI18n } from "@/lib/i18n"

import { OperationPermissionCenter } from "../operation-permission-center"

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }))
vi.mock("@/lib/platform", () => ({ isMac: () => true }))
vi.mock("@/bindings", () => ({
  commands: {
    permissionsCenterStatus: vi.fn(async () => [
      { id: "accessibility", granted: true, state: "authorized" },
      { id: "screenRecording", granted: false, state: "notAuthorized" },
      { id: "microphone", granted: false, state: "notDetermined" },
      { id: "fullDiskAccess", granted: false, state: "notAuthorized" },
      { id: "automation", granted: false, state: "settingsOnly" },
      { id: "notifications", granted: true, state: "authorized" },
      { id: "location", granted: true, state: "authorized" },
      { id: "camera", granted: true, state: "authorized" },
      { id: "inputMonitoring", granted: true, state: "authorized" }
    ]),
    permissionsCenterRequest: vi.fn(async () => null),
    permissionsCenterOpenSettings: vi.fn(async () => null),
    permissionsCenterOpenUrl: vi.fn(async () => null)
  }
}))

beforeAll(async () => {
  await initI18n("en")
})

beforeEach(() => {
  vi.clearAllMocks()
})

test("shows observable statuses and opens the correct authorization path", async () => {
  const { container } = render(<OperationPermissionCenter />)
  await waitFor(() => expect(screen.getAllByText("Granted")).toHaveLength(2))
  expect(screen.getAllByRole("listitem").map((row) => row.getAttribute("data-permission"))).toEqual([
    "fullDiskAccess", "screenRecording", "accessibility", "microphone", "automation", "notifications"
  ])
  for (const id of ["accessibility", "notifications"]) {
    const row = container.querySelector(`[data-permission="${id}"]`)
    if (!(row instanceof HTMLElement)) throw new Error(`Missing row ${id}`)
    expect(within(row).queryByRole("button")).toBeNull()
  }

  const microphone = container.querySelector('[data-permission="microphone"]')
  if (!(microphone instanceof HTMLElement)) throw new Error("Missing microphone row")
  fireEvent.click(within(microphone).getByRole("button"))
  await waitFor(() =>
    expect(vi.mocked(commands.permissionsCenterRequest)).toHaveBeenCalledWith({ permission: "microphone" })
  )

  const screenRecording = container.querySelector('[data-permission="screenRecording"]')
  if (screenRecording === null) throw new Error("screen recording row missing")
  await waitFor(() => expect(screenRecording.querySelector("button")).not.toBeDisabled())
  fireEvent.click(screenRecording.querySelector("button") as HTMLButtonElement)
  await waitFor(() =>
    expect(vi.mocked(commands.permissionsCenterOpenSettings)).toHaveBeenCalledWith({ permission: "screenRecording" })
  )
})

test("settings-only permissions use the backend System Settings deep link", async () => {
  const { container } = render(<OperationPermissionCenter />)
  const automation = container.querySelector('[data-permission="automation"]')
  if (!(automation instanceof HTMLElement)) throw new Error("Missing automation row")
  expect(within(automation).getByText("Confirm in Settings")).toBeInTheDocument()
  expect(within(automation).queryByText("Granted")).toBeNull()
  fireEvent.click(within(automation).getByRole("button", { name: "Check in Settings" }))
  await waitFor(() =>
    expect(vi.mocked(commands.permissionsCenterOpenUrl)).toHaveBeenCalledWith({
      url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
    })
  )
})

test("notifications use their own System Settings pane when not granted", async () => {
  vi.mocked(commands.permissionsCenterStatus).mockResolvedValueOnce([
    { id: "notifications", granted: false, state: "denied" }
  ])
  const { container } = render(<OperationPermissionCenter />)
  const notifications = container.querySelector('[data-permission="notifications"]')
  if (!(notifications instanceof HTMLElement)) throw new Error("Missing notifications row")
  fireEvent.click(await within(notifications).findByRole("button", { name: "Authorize" }))
  await waitFor(() =>
    expect(vi.mocked(commands.permissionsCenterOpenUrl)).toHaveBeenCalledWith({
      url: "x-apple.systempreferences:com.apple.preference.notifications"
    })
  )
})
