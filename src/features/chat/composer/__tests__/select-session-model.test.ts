import { afterEach, expect, test, vi } from "vitest"

const { switchSessionModel, pendingModelFor, fork, archive, log, success, info, error } = vi.hoisted(() => ({
  switchSessionModel: vi.fn(),
  pendingModelFor: vi.fn(),
  fork: vi.fn(),
  archive: vi.fn(),
  log: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  error: vi.fn()
}))

vi.mock("@/lib/client", () => ({
  client: {
    state: {
      sessionList: [{ sessionId: "old", cwd: "/tmp/project", title: "Weekly report" }],
      archivedSessions: []
    },
    switchSessionModel,
    pendingModelFor,
    fork,
    archive,
    log
  }
}))
vi.mock("sonner", () => ({ toast: { success, info, error } }))
vi.mock("@/lib/i18n", () => ({ default: { t: (key: string) => key } }))
vi.mock("@/lib/error-text", () => ({ describeError: (value: unknown) => String(value) }))

import { MODEL_FORK_EVENT, type ModelForkDetail, selectSessionModel } from "../select-session-model"

afterEach(() => {
  vi.clearAllMocks()
  pendingModelFor.mockReturnValue(null)
})

test("writes the model on the existing thread without forking or archiving", async () => {
  switchSessionModel.mockResolvedValueOnce(undefined)

  const seen: ModelForkDetail[] = []
  const listener = (event: Event) => seen.push((event as CustomEvent<ModelForkDetail>).detail)
  window.addEventListener(MODEL_FORK_EVENT, listener)

  await selectSessionModel("old", "gateway:deepseek:deepseek-v4-pro")

  expect(switchSessionModel).toHaveBeenCalledWith("old", "gateway:deepseek:deepseek-v4-pro")
  expect(fork).not.toHaveBeenCalled()
  expect(archive).not.toHaveBeenCalled()
  expect(seen).toEqual([])
  expect(success).toHaveBeenCalled()
  window.removeEventListener(MODEL_FORK_EVENT, listener)
})

test("reports a provider-pinned thread without creating a replacement", async () => {
  switchSessionModel.mockRejectedValueOnce(new Error("Could not change the session provider: provider is pinned"))

  await selectSessionModel("old", "gateway:deepseek:deepseek-v4-pro")

  expect(fork).not.toHaveBeenCalled()
  expect(archive).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalled()
  expect(error).toHaveBeenCalled()
})

test("reports an ordinary model failure without creating a replacement", async () => {
  switchSessionModel.mockRejectedValueOnce(new Error("model is not available"))

  await selectSessionModel("old", "gateway:deepseek:deepseek-v4-pro")

  expect(fork).not.toHaveBeenCalled()
  expect(archive).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalled()
})

test("a busy turn reports a parked switch instead of claiming it already applied", async () => {
  switchSessionModel.mockResolvedValueOnce(undefined)
  pendingModelFor.mockReturnValueOnce("gateway:deepseek:deepseek-v4-pro")

  await selectSessionModel("old", "gateway:deepseek:deepseek-v4-pro")

  expect(info).toHaveBeenCalledWith("chat.pendingModelBusy", { id: "model-choice:old" })
  expect(success).not.toHaveBeenCalled()
})
