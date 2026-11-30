import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeAll, beforeEach, expect, test, vi } from "vitest"

import { initI18n } from "@/lib/i18n"

const host = vi.hoisted(() => ({
  listener: undefined as ((event: { payload: string }) => void) | undefined,
  status: vi.fn(),
  start: vi.fn(),
  send: vi.fn(),
  apply: vi.fn(),
  load: vi.fn(),
  open: vi.fn()
}))

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_event: string, listener: typeof host.listener) => {
    host.listener = listener
    return () => { host.listener = undefined }
  }
}))
vi.mock("@/bindings", () => ({
  commands: { antigravityStatus: host.status, antigravityStart: host.start, antigravitySend: host.send }
}))
vi.mock("@/lib/providers", () => ({ applyProvidersWhenIdle: host.apply, loadProviders: host.load }))
vi.mock("@/lib/open", () => ({ openExternal: host.open }))

import { GeminiPlanDemoCard } from "../gemini-plan-demo-card"

beforeAll(() => initI18n("en"))

beforeEach(() => {
  vi.clearAllMocks()
  host.listener = undefined
  host.status.mockResolvedValue({ installed: false, signedIn: false, authType: null })
  host.start.mockResolvedValue(null)
  host.send.mockResolvedValue(null)
  host.apply.mockResolvedValue(null)
  host.load.mockResolvedValue(null)
  host.open.mockResolvedValue(null)
})

test("Gemini card reads status on first open without applying provider changes", async () => {
  render(<GeminiPlanDemoCard />)
  expect(await screen.findByText("Gemini")).toBeVisible()
  await waitFor(() => expect(host.status).toHaveBeenCalled())
  expect(host.apply).not.toHaveBeenCalled()
  expect(host.load).toHaveBeenCalled()
})

test("an uninstalled Gemini component starts installation without opening Google OAuth", async () => {
  render(<GeminiPlanDemoCard />)
  fireEvent.click(await screen.findByRole("button", { name: "Install component" }))
  await waitFor(() => expect(host.start).toHaveBeenCalledOnce())
  expect(host.send).toHaveBeenCalledWith({ message: JSON.stringify({ type: "initialize" }) })
  expect(host.send.mock.calls.map(([value]) => JSON.parse(value.message).type)).not.toContain("login")
})

test("an installed but signed-out Gemini component offers Google login only", async () => {
  host.status.mockResolvedValue({ installed: true, signedIn: false, authType: "oauth-personal" })
  render(<GeminiPlanDemoCard />)
  expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeVisible()
  expect(screen.queryByRole("button", { name: "View official usage" })).not.toBeInTheDocument()
  expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument()
})

test("a signed-in Gemini account has an official usage link and no stale technical blocks", async () => {
  host.status.mockResolvedValue({ installed: true, signedIn: true, authType: "oauth-personal" })
  render(<GeminiPlanDemoCard />)
  expect(await screen.findByText("Google account", { selector: "p.text-sm" })).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "View official usage" }))
  await waitFor(() => expect(host.open).toHaveBeenCalledWith("https://gemini.google.com/usage"))
  expect(screen.queryByText("Available models")).not.toBeInTheDocument()
  expect(screen.queryByText("Experimental and account boundary")).not.toBeInTheDocument()
})
