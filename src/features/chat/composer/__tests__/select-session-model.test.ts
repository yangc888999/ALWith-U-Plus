import { afterEach, expect, test, vi } from "vitest"

const { setConfig, fork, archive, log, success, error } = vi.hoisted(() => ({
  setConfig: vi.fn(),
  fork: vi.fn(),
  archive: vi.fn(),
  log: vi.fn(),
  success: vi.fn(),
  error: vi.fn()
}))

vi.mock("@/lib/client", () => ({
  client: {
    state: {
      sessionList: [{ sessionId: "old", cwd: "/tmp/project", title: "Weekly report" }],
      archivedSessions: []
    },
    setConfig,
    fork,
    archive,
    log
  }
}))
vi.mock("sonner", () => ({ toast: { success, error } }))
vi.mock("@/lib/i18n", () => ({ default: { t: (key: string) => key } }))
vi.mock("@/lib/error-text", () => ({ describeError: (value: unknown) => String(value) }))

import { MODEL_FORK_EVENT, type ModelForkDetail, selectSessionModel } from "../select-session-model"

afterEach(() => {
  vi.clearAllMocks()
})

test("writes the model on the existing thread without forking or archiving", async () => {
  setConfig.mockResolvedValueOnce(undefined)

  const seen: ModelForkDetail[] = []
  const listener = (event: Event) => seen.push((event as CustomEvent<ModelForkDetail>).detail)
  window.addEventListener(MODEL_FORK_EVENT, listener)

  await selectSessionModel("old", "gateway:deepseek:deepseek-v4-pro")

  expect(setConfig).toHaveBeenCalledWith("old", "model", "gateway:deepseek:deepseek-v4-pro")
  expect(fork).not.toHaveBeenCalled()
  expect(archive).not.toHaveBeenCalled()
  expect(seen).toEqual([])
  expect(success).toHaveBeenCalled()
  window.removeEventListener(MODEL_FORK_EVENT, listener)
})

test("reports a provider-pinned thread without creating a replacement", async () => {
  setConfig.mockRejectedValueOnce(new Error("Could not change the session provider: provider is pinned"))

  await selectSessionModel("old", "gateway:deepseek:deepseek-v4-pro")

  expect(fork).not.toHaveBeenCalled()
  expect(archive).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalled()
  expect(error).toHaveBeenCalled()
})

test("reports an ordinary model failure without creating a replacement", async () => {
  setConfig.mockRejectedValueOnce(new Error("model is not available"))

  await selectSessionModel("old", "gateway:deepseek:deepseek-v4-pro")

  expect(fork).not.toHaveBeenCalled()
  expect(archive).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalled()
})
