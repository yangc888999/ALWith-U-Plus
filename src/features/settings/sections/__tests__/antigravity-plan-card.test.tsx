import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeAll, beforeEach, expect, test, vi } from "vitest"

import { initI18n } from "@/lib/i18n"

const host = vi.hoisted(() => ({
  listeners: [] as Array<(event: { payload: string }) => void>,
  listener: undefined as ((event: { payload: string }) => void) | undefined,
  status: vi.fn(),
  start: vi.fn(),
  send: vi.fn(),
  recheck: vi.fn(),
  apply: vi.fn(),
  load: vi.fn(),
  open: vi.fn(),
  syncModels: vi.fn(),
  resetSync: vi.fn()
}))

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_event: string, listener: typeof host.listener) => {
    if (listener !== undefined) host.listeners.push(listener)
    host.listener = (event) => {
      for (const registered of host.listeners) registered(event)
    }
    return () => {
      if (listener === undefined) return
      host.listeners = host.listeners.filter((registered) => registered !== listener)
    }
  }
}))
vi.mock("@/bindings", () => ({
  commands: {
    antigravityStatus: host.status,
    antigravityStart: host.start,
    antigravitySend: host.send,
    antigravityRecheck: host.recheck
  }
}))
vi.mock("@/features/antigravity/model-sync", () => ({
  resetAntigravityModelSync: host.resetSync,
  syncAntigravityModels: host.syncModels
}))
vi.mock("@/lib/providers", () => ({ applyProvidersWhenIdle: host.apply, loadProviders: host.load }))
vi.mock("@/lib/open", () => ({ openExternal: host.open }))

import { AntigravityPlanCard } from "../antigravity-plan-card"

beforeAll(() => initI18n("en"))

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  host.listeners = []
  host.listener = undefined
  host.status.mockResolvedValue({ installed: false, signedIn: false, authType: null })
  host.start.mockResolvedValue(null)
  host.send.mockResolvedValue(null)
  host.recheck.mockResolvedValue(null)
  host.apply.mockResolvedValue(null)
  host.load.mockResolvedValue(null)
  host.open.mockResolvedValue(null)
  host.syncModels.mockResolvedValue(null)
})

test("Antigravity card reads status on first open without applying provider changes", async () => {
  render(<AntigravityPlanCard />)
  expect(await screen.findByText("Antigravity")).toBeVisible()
  await waitFor(() => expect(host.status).toHaveBeenCalled())
  expect(host.apply).not.toHaveBeenCalled()
  expect(host.load).toHaveBeenCalled()
})

test("an uninstalled Antigravity component starts installation without opening Google OAuth", async () => {
  render(<AntigravityPlanCard />)
  fireEvent.click(await screen.findByRole("button", { name: "Install component" }))
  await waitFor(() => expect(host.start).toHaveBeenCalledOnce())
  expect(host.send).toHaveBeenCalledWith({ message: JSON.stringify({ type: "initialize" }) })
  expect(host.send.mock.calls.map(([value]) => JSON.parse(value.message).type)).not.toContain("login")
})

test("an installed but signed-out Antigravity component offers Google login only", async () => {
  host.status.mockResolvedValue({ installed: true, signedIn: false, authType: "oauth-personal" })
  render(<AntigravityPlanCard />)
  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible()
  expect(screen.queryByRole("button", { name: "View official usage" })).not.toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument()
})

test("a signed-in Antigravity account has an official usage link and no stale technical blocks", async () => {
  host.status.mockResolvedValue({ installed: true, signedIn: true, authType: "oauth-personal" })
  render(<AntigravityPlanCard />)
  expect(await screen.findByText("Google account", { selector: "p.text-sm" })).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "View official usage" }))
  await waitFor(() =>
    expect(host.open).toHaveBeenCalledWith(
      "https://antigravity.google.com/remote?project=outside-of-project&settingsOpen=true&settingsScreen=General"
    )
  )
  expect(screen.queryByText("Available models")).not.toBeInTheDocument()
  expect(screen.queryByText("Experimental and account boundary")).not.toBeInTheDocument()
})

test("a signed-in Antigravity account renders the live quota window", async () => {
  host.status.mockResolvedValue({ installed: true, signedIn: true, authType: "oauth-personal" })
  render(<AntigravityPlanCard />)
  await waitFor(() => expect(host.send).toHaveBeenCalled())
  const usageCall = host.send.mock.calls
    .map(([value]) => JSON.parse(value.message) as { type: string; readId?: string })
    .find((message) => message.type === "usage")
  expect(usageCall?.readId).toBeTruthy()
  act(() => {
    host.listener?.({
      payload: JSON.stringify({
        type: "usage",
        readId: usageCall?.readId,
        usage: {
          status: "ready",
          limits: [
            {
              group: "Gemini Models",
              label: "7 days",
              resetsAt: Date.UTC(2026, 11, 10, 15, 38),
              remainingPercent: 90
            }
          ]
        }
      })
    })
  })
  expect(await screen.findByText("7 days")).toBeVisible()
  expect(screen.getByText("90% remaining")).toBeVisible()
  expect(screen.getByText(/Resets/)).toBeVisible()
})

test("a cached quota snapshot paints before the status response arrives", async () => {
  let resolveStatus: ((value: unknown) => void) | undefined
  host.status.mockReturnValue(new Promise((resolve) => (resolveStatus = resolve)))
  window.localStorage.setItem(
    "alwith.antigravity.usage.v1",
    JSON.stringify({
      usage: {
        status: "ready",
        limits: [
          {
            group: "Gemini Models",
            label: "7 days",
            resetsAt: Date.UTC(2026, 11, 10, 15, 38),
            remainingPercent: 90
          }
        ]
      },
      updatedAt: Date.UTC(2026, 11, 8, 8, 0)
    })
  )

  render(<AntigravityPlanCard />)
  expect(await screen.findByText("7 days")).toBeVisible()
  expect(screen.getByText("90% remaining")).toBeVisible()
  expect(screen.getByRole("button", { name: "Refresh quota" })).toBeDisabled()

  act(() => resolveStatus?.({ installed: true, signedIn: true, authType: "oauth-personal" }))
  await waitFor(() => expect(host.status).toHaveBeenCalledOnce())
})

test("a refused account is marked blocked and can be rechecked without signing out", async () => {
  host.status.mockResolvedValue({
    installed: true,
    signedIn: true,
    authType: "oauth-personal",
    accountEmail: "reader@example.com",
    inferenceBlocked: true,
    blockedReason: "antigravity_region_unsupported"
  })
  render(<AntigravityPlanCard />)

  expect(await screen.findByText("Inference is unavailable on this account or network")).toBeVisible()
  expect(screen.getByText("reader@example.com")).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "Recheck" }))

  await waitFor(() => expect(host.recheck).toHaveBeenCalledOnce())
  expect(host.resetSync).toHaveBeenCalled()
})
