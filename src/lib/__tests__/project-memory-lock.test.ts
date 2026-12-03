import { expect, test, vi } from "vitest"

const invoke = vi.hoisted(() => vi.fn())
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }))
vi.mock("@tauri-apps/plugin-log", () => ({ info: async () => {} }))

const { appendProjectMemory, beginProjectMemoryCompression, snapshotProjectMemory } = await import("../project-memory")

test("compression defers appends without blocking the snapshot", async () => {
  const calls: string[] = []
  invoke.mockReset().mockImplementation(async (command: string) => {
    calls.push(command)
    return null
  })
  const release = await beginProjectMemoryCompression("/project-lock")
  const append = appendProjectMemory("/project-lock", "new turn")
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(calls).not.toContain("project_memory_append")

  await snapshotProjectMemory("/project-lock")
  expect(calls).toContain("project_memory_snapshot")

  release()
  await append
  expect(calls).toContain("project_memory_append")
})

test("compression waits for appends already queued before the gate exists", async () => {
  const calls: string[] = []
  invoke.mockReset().mockImplementation(async (command: string) => {
    calls.push(command)
    return null
  })
  const first = appendProjectMemory("/project-queued-lock", "first")
  const second = appendProjectMemory("/project-queued-lock", "second")
  const release = await beginProjectMemoryCompression("/project-queued-lock")
  await Promise.all([first, second])
  expect(calls.filter((command) => command === "project_memory_append")).toHaveLength(2)
  await snapshotProjectMemory("/project-queued-lock")
  expect(calls).toContain("project_memory_snapshot")
  release()
})

test("a failed append stays visible to callers and does not poison the next append", async () => {
  invoke
    .mockReset()
    .mockRejectedValueOnce(new Error("disk unavailable"))
    .mockResolvedValueOnce(null)

  await expect(appendProjectMemory("/project-write-failure", "first")).rejects.toThrow("disk unavailable")
  await expect(appendProjectMemory("/project-write-failure", "second")).resolves.toBeUndefined()
  expect(invoke).toHaveBeenCalledTimes(2)
})

test("a failed queued append cannot leave compression permanently locked", async () => {
  invoke.mockReset().mockRejectedValueOnce(new Error("disk unavailable")).mockResolvedValue(null)

  const first = appendProjectMemory("/project-failed-gate", "first")
  const firstFailure = first.then(
    () => null,
    (error: unknown) => error
  )
  await expect(beginProjectMemoryCompression("/project-failed-gate")).rejects.toThrow("disk unavailable")
  await expect(appendProjectMemory("/project-failed-gate", "second")).resolves.toBeUndefined()
  expect(await firstFailure).toBeInstanceOf(Error)
})
